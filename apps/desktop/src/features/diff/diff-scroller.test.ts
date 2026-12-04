import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Window } from "happy-dom"

import { loadOrder, TabVirtualizer } from "./diff-scroller"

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
      '<div class="diff-file-stack"><div class="diff-file-slot"></div></div><div class="diff-scroll-tail"></div>'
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

  test("realigns the target as soon as a preceding diff resizes", async () => {
    const root = placed(0, 600)
    Object.defineProperty(root, "scrollHeight", { value: 2000 })
    const preceding = placed(0, 300)
    const target = placed(300, 300)
    let targetTop = 300
    Object.defineProperty(target, "offsetTop", { get: () => targetTop })
    root.append(preceding, target)
    window.document.body.append(root)

    const virtualizer = new TabVirtualizer()
    const originalObserver = globalThis.ResizeObserver
    let resize!: () => void
    try {
      virtualizer.setup(root as unknown as HTMLElement)
      globalThis.ResizeObserver = class extends originalObserver {
        constructor(callback: ResizeObserverCallback) {
          super(callback)
          resize = () => callback([], this)
        }
      }
      const completed: string[] = []
      virtualizer.scrollToCard(target as unknown as HTMLElement, (result) =>
        completed.push(result),
      )
      expect(completed).toEqual([])
      await nextFrame()
      expect(root.scrollTop).toBe(300)
      await nextFrame()
      expect(completed).toEqual(["settled"])

      targetTop = 450
      resize()

      expect(root.scrollTop).toBe(450)
      expect(completed).toEqual(["settled"])
    } finally {
      globalThis.ResizeObserver = originalObserver
      virtualizer.cancelScroll()
      virtualizer.cleanUp()
      root.remove()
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
