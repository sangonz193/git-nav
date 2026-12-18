import type { ChangedFile } from "@workspace/ipc/generated/ChangedFile"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Window } from "happy-dom"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"

import {
  loadOrder,
  restoreDiffFileOnVisibility,
  TabVirtualizer,
  useDiffScroller,
} from "./diff-scroller"

describe("loadOrder", () => {
  test("takes the card being read and those below it before the ones above", () => {
    expect(loadOrder(["a", "b", "c", "d", "e"], 2)).toEqual([
      "c",
      "d",
      "e",
      "b",
      "a",
    ])
  })
})

describe("restoreDiffFileOnVisibility", () => {
  const target = {
    status: "modified",
    oldPath: "src/target.ts",
    newPath: "src/target.ts",
    oldOid: null,
    newOid: null,
    additions: 1,
    deletions: 1,
    isBinary: false,
    splitRows: 1,
    unifiedRows: 2,
    hunkRows: 1,
  } satisfies ChangedFile

  function restoredTab(isVisible: boolean) {
    type ScrollToFile = Parameters<typeof restoreDiffFileOnVisibility>[3]
    const listeners = new Set<(event: { isVisible: boolean }) => void>()
    const panel = {
      isVisible,
      onDidVisibilityChange(listener: (event: { isVisible: boolean }) => void) {
        listeners.add(listener)
        return { dispose: () => listeners.delete(listener) }
      },
    }
    const pendingPath = { current: target.newPath as string | null }
    const requests: Parameters<ScrollToFile>[] = []
    const start = (files: ChangedFile[] = [target]) =>
      restoreDiffFileOnVisibility(
        panel,
        files,
        pendingPath,
        (...request) => requests.push(request),
        () => {},
      )
    const setVisible = (visible: boolean) => {
      panel.isVisible = visible
      for (const listener of listeners) listener({ isVisible: visible })
    }
    return { pendingPath, requests, start, setVisible }
  }

  test("waits for a background tab and retains its path when hidden mid-scroll", async () => {
    const { pendingPath, requests, start, setVisible } = restoredTab(false)
    const dispose = start()
    await Promise.resolve()
    expect(requests).toHaveLength(0)

    setVisible(true)
    await Promise.resolve()
    expect(requests[0]?.[0]).toBe(target)
    setVisible(false)
    requests[0][1]("cancelled")
    await Promise.resolve()
    expect(pendingPath.current).toBe(target.newPath)

    setVisible(true)
    await Promise.resolve()
    expect(requests[1]?.[0]).toBe(target)
    expect(pendingPath.current).toBe(target.newPath)
    requests[1][1]("settled")
    await Promise.resolve()
    expect(pendingPath.current).toBeNull()
    dispose()
  })

  test("retries when relisting cancels the scroll before the restore effect is replaced", async () => {
    const { pendingPath, requests, start } = restoredTab(true)
    const dispose = start()
    await Promise.resolve()
    requests[0][1]("cancelled")
    dispose()

    const relisted = { ...target }
    const disposeRelisted = start([relisted])
    await Promise.resolve()
    expect(requests[1]?.[0]).toBe(relisted)
    expect(pendingPath.current).toBe(target.newPath)
    requests[1][1]("settled")
    await Promise.resolve()
    expect(pendingPath.current).toBeNull()
    disposeRelisted()
  })
})

describe("TabVirtualizer", () => {
  const window = new Window({ url: "http://localhost" })
  const replaced = {
    window,
    document: window.document,
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    Document: window.Document,
    HTMLElement: window.HTMLElement,
    IntersectionObserver: window.IntersectionObserver,
    ResizeObserver: window.ResizeObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const previous = Object.keys(replaced).map(
    (name) =>
      [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  beforeAll(() => {
    for (const [name, value] of Object.entries(replaced)) {
      Object.defineProperty(globalThis, name, {
        configurable: true,
        writable: true,
        value,
      })
    }
  })
  afterAll(() => {
    for (const [name, descriptor] of previous) {
      if (descriptor) {
        Object.defineProperty(globalThis, name, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, name)
      }
    }
  })

  test("reserves scroll space for a short final file in the shared diff layout", async () => {
    const sheet = new window.CSSStyleSheet()
    sheet.replaceSync(
      await Bun.file(new URL("../../App.css", import.meta.url)).text(),
    )
    const doc = window.document
    doc.adoptedStyleSheets = [sheet]
    const scroller = doc.createElement("div")
    scroller.className = "diff-view-container"
    scroller.innerHTML =
      '<div class="diff-file-stack"><div class="diff-file-slot" data-last-file></div></div><div class="diff-scroll-tail"></div>'
    scroller.style.setProperty("--diff-view-height", "400px")
    doc.body.append(scroller)
    expect(
      window.getComputedStyle(scroller.querySelector(".diff-file-slot")!)
        .minHeight,
    ).toBe("calc(400px / 2)")
    expect(window.getComputedStyle(scroller.lastElementChild!).height).toBe(
      "50%",
    )
    scroller.remove()
    doc.adoptedStyleSheets = []
  })

  const nextFrame = () =>
    new Promise((resolve) => window.requestAnimationFrame(resolve))

  // happy-dom lays nothing out, so each box reports the place it would have.
  function placed(top: number, height: number) {
    const element = window.document.createElement("div")
    Object.defineProperties(element, {
      getBoundingClientRect: { value: () => ({ top, height }) },
      offsetHeight: { value: height },
    })
    return element
  }

  test.each([
    [
      "keeps the target aligned in the same frame when a preceding diff resizes",
      true,
    ],
    ["moves the next card in the same frame when a visible diff grows", false],
  ])("%s", async (_, alignTarget) => {
    const original = Object.getOwnPropertyDescriptor(window, "ResizeObserver")!
    const reports = new Map<HTMLElement, (height: number) => void>()
    class TestResizeObserver {
      #callback

      constructor(
        callback: (
          entries: Pick<ResizeObserverEntry, "target" | "borderBoxSize">[],
        ) => void,
      ) {
        this.#callback = callback
      }

      observe(node: HTMLElement) {
        reports.set(node, (height) =>
          this.#callback([
            {
              target: node,
              borderBoxSize: [{ blockSize: height, inlineSize: 800 }],
            },
          ]),
        )
      }

      unobserve(node: HTMLElement) {
        reports.delete(node)
      }

      disconnect() {}
    }
    Object.defineProperty(window, "ResizeObserver", {
      configurable: true,
      value: TestResizeObserver,
    })
    const container = window.document.createElement("div")
    window.document.body.append(container)
    const root = createRoot(container as unknown as HTMLElement)
    const files = ["preceding", "target"].map(
      (newPath) =>
        ({
          status: "modified",
          oldPath: newPath,
          newPath,
          oldOid: null,
          newOid: null,
          additions: 1,
          deletions: 1,
          isBinary: false,
          splitRows: 1,
          unifiedRows: 2,
          hunkRows: 0,
        }) satisfies ChangedFile,
    )
    const options = {
      allExpanded: new Set<string>(),
      expanded: new Set<string>(),
      files,
      hasNotice: false,
      isFolded: () => false,
      isNarrow: false,
      keyOf: (file: ChangedFile) => file.newPath!,
      layoutKey: "wide",
      panel: { onDidVisibilityChange: () => ({ dispose() {} }) },
      request() {},
      resetKey: "scope",
      shouldLoad: () => true,
      split: true,
      wrap: false,
    }
    let view!: ReturnType<typeof useDiffScroller>
    const observeScroller = (node: HTMLDivElement) => {
      Object.defineProperties(node, {
        offsetWidth: { value: 800 },
        offsetHeight: { value: 600 },
        clientHeight: { value: 600 },
        scrollHeight: { value: 2000 },
      })
      return view.setScroller(node)
    }
    const observeCard = (node: HTMLDivElement) => {
      Object.defineProperties(node, {
        offsetTop: { get: () => Number.parseFloat(node.style.top) },
        offsetHeight: { value: 300 },
      })
      return view.observeCard(node)
    }
    const measure = (node: HTMLElement | null) => {
      if (node)
        Object.defineProperty(node, "offsetHeight", {
          get: () => Number(node.dataset.height ?? 288),
        })
      view.measure(node)
    }
    function Stack() {
      view = useDiffScroller(options)
      return createElement(
        "div",
        { ref: observeScroller },
        createElement(
          "div",
          null,
          view.items.map(({ file, index, top }) =>
            createElement(
              "div",
              {
                key: file.newPath,
                "data-file-key": file.newPath,
                style: { top },
                ref: observeCard,
              },
              createElement("article", { "data-index": index, ref: measure }),
            ),
          ),
        ),
      )
    }

    try {
      await act(() => root.render(createElement(Stack)))
      const scroller = container.firstElementChild as unknown as HTMLElement
      const preceding = scroller.querySelector<HTMLElement>('[data-index="1"]')!
      const target = scroller.querySelector<HTMLElement>(
        '[data-file-key="target"]',
      )!
      if (alignTarget) {
        const completed: string[] = []
        await act(async () => {
          view.scrollToFile(files[1], (result) => completed.push(result))
          await nextFrame()
          await nextFrame()
        })
        expect(completed).toEqual(["settled"])
        await act(() =>
          scroller.dispatchEvent(
            new window.Event("scroll") as unknown as Event,
          ),
        )
      }
      expect(scroller.scrollTop).toBe(alignTarget ? 300 : 0)
      expect(target.offsetTop).toBe(300)

      await act(() => {
        preceding.dataset.height = "438"
        reports.get(preceding)!(438)
        expect(view.items[1]?.top).toBe(300)
        expect(scroller.scrollTop).toBe(alignTarget ? 450 : 0)
        expect(target.style.top).toBe("450px")
      })
      expect(view.items[1]?.top).toBe(450)
      expect(target.style.top).toBe("450px")
    } finally {
      await act(() => root.unmount())
      container.remove()
      Object.defineProperty(window, "ResizeObserver", original)
    }
  })

  test("redraws the diffs near the restored offset on the frame after the tab comes back", async () => {
    const root = placed(0, 600)
    Object.defineProperties(root, {
      scrollTop: { value: 5000, writable: true },
      scrollHeight: { value: 200_000 },
    })
    const content = window.document.createElement("div")
    const near = placed(100, 300)
    const far = placed(100_000, 300)
    content.append(near, far)
    root.append(content)
    window.document.body.append(root)

    const calls: string[] = []
    const instance = (name: string) => ({
      onRender: () => {
        calls.push(`render ${name}`)
        return false
      },
      reconcileHeights: () => false,
      setVisibility: (visible: boolean) =>
        calls.push(`${name} ${visible ? "shown" : "hidden"}`),
    })
    const virtualizer = new TabVirtualizer()
    virtualizer.setup(root as unknown as HTMLElement)
    virtualizer.connect(near as unknown as HTMLElement, instance("near"))
    virtualizer.connect(far as unknown as HTMLElement, instance("far"))
    await nextFrame()
    await nextFrame()
    calls.length = 0

    virtualizer.renderInView()
    await nextFrame()

    expect(calls).toContain("near shown")
    expect(calls).not.toContain("far shown")
    expect(calls).toContain("render near")
    virtualizer.cleanUp()
    root.remove()
  })
})
