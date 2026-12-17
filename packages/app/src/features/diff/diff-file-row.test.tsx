import type { ChangedFile } from "@workspace/ipc/generated/ChangedFile"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Window } from "happy-dom"
import { act, useCallback, type ComponentProps } from "react"
import { flushSync } from "react-dom"
import { createRoot, type Root } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"

import { TooltipProvider } from "@workspace/shadcn/components/tooltip"
import { DiffFileRow } from "./diff-file-row"
import type { DiffEntry } from "./diff-files"
import { useDiffScroller } from "./diff-scroller"

const file = (overrides: Partial<ChangedFile> = {}) =>
  ({
    status: "modified",
    oldPath: "src/index.ts",
    newPath: "src/index.ts",
    oldOid: "a".repeat(40),
    newOid: "b".repeat(40),
    additions: 1,
    deletions: 1,
    isBinary: false,
    splitRows: 1,
    unifiedRows: 2,
    hunkRows: 0,
    ...overrides,
  }) satisfies ChangedFile

const loaded = {
  state: "loaded",
  data: {
    oldFile: { fileName: "src/index.ts", content: "one\n" },
    newFile: { fileName: "src/index.ts", content: "two\n" },
    ignoreWhitespace: false,
    stripTrailingCr: false,
  },
} satisfies DiffEntry

const actions = {
  onCollapseUnchanged: () => {},
  onExpand: () => {},
  onExpandAll: () => {},
  onToggleCollapsed: () => {},
  onToggleMark: () => {},
}

function row(props: Partial<ComponentProps<typeof DiffFileRow>> = {}) {
  return (
    <TooltipProvider>
      <DiffFileRow
        actions={actions}
        allExpanded={false}
        collapsed={false}
        dimmed={false}
        entry={undefined}
        expanded={false}
        file={file()}
        fileKey="key"
        expansions={new Map()}
        index={1}
        last
        measure={() => {}}
        sizeKey="key"
        top={0}
        markDisabled={false}
        markLabel="Viewed"
        marked={false}
        observe={() => () => {}}
        split
        theme="light"
        viewGeneration={0}
        wrap={false}
        {...props}
      />
    </TooltipProvider>
  )
}

function render({
  changed = file(),
  ...props
}: Partial<ComponentProps<typeof DiffFileRow>> & { changed?: ChangedFile }) {
  return renderToStaticMarkup(row({ file: changed, ...props }))
}

describe("DiffFileRow", () => {
  test("mounts the diff view once the diff has loaded", () => {
    const markup = render({ entry: loaded })

    expect(markup).toContain('data-file-key="key"')
    expect(markup).toContain("<diffs-container")
    expect(markup).toContain("Expand all lines")
  })

  test("holds the diff's estimated room while it loads", () => {
    const markup = render({ entry: undefined })

    expect(markup).not.toContain("<diffs-container")
    expect(markup).toMatch(/style="height:\d+px"/)
  })

  test("keeps only the header of a folded file", () => {
    const markup = render({ collapsed: true, entry: loaded })

    expect(markup).not.toContain("<diffs-container")
    expect(markup).not.toContain("Expand all lines")
  })

  test("says a file kept its content instead of drawing an empty diff, until every line is shown", () => {
    const renamed = file({
      status: "renamed",
      oldPath: "src/old.ts",
      additions: 0,
      deletions: 0,
      splitRows: 0,
      unifiedRows: 0,
    })
    const unchanged = (
      oldContent: string,
      newContent: string,
      ignoreWhitespace = false,
      stripTrailingCr = false,
    ) =>
      ({
        state: "loaded",
        data: {
          ...loaded.data,
          ignoreWhitespace,
          stripTrailingCr,
          oldFile: { fileName: "src/old.ts", content: oldContent },
          newFile: { fileName: "src/index.ts", content: newContent },
        },
      }) satisfies DiffEntry

    const markup = render({
      changed: renamed,
      entry: unchanged("one\n", "one\n"),
    })
    expect(markup).toContain("No content changes")
    expect(markup).toContain("Show file")
    expect(markup).not.toContain("<diffs-container")
    expect(
      render({ changed: renamed, entry: unchanged("one\n", " one\n", true) }),
    ).toContain("Only whitespace changed")
    expect(
      render({
        changed: renamed,
        entry: unchanged("one\n", "one\r\n", false, true),
      }),
    ).toContain("No content changes")
    expect(render({ changed: renamed, entry: unchanged("", "") })).toContain(
      "Empty file",
    )
    expect(
      render({
        allExpanded: true,
        changed: renamed,
        entry: unchanged("one\n", "one\n"),
      }),
    ).toContain("<diffs-container")
  })

  test("keeps the empty-file notice without an expand toggle, even when every line is shown", () => {
    const markup = render({
      allExpanded: true,
      entry: {
        state: "loaded",
        data: {
          ...loaded.data,
          oldFile: { fileName: "src/index.ts", content: "" },
          newFile: { fileName: "src/index.ts", content: "" },
        },
      },
    })

    expect(markup).toContain("Empty file")
    expect(markup).not.toContain("<diffs-container")
    expect(markup).not.toContain("Expand all lines")
    expect(markup).not.toContain("Collapse unchanged lines")
  })

  test("asks before showing a large diff", () => {
    const large = file({ additions: 1201 })

    expect(render({ changed: large, entry: loaded })).toContain("Show diff")
    expect(render({ changed: large, entry: loaded, expanded: true })).toContain(
      "<diffs-container",
    )
  })

  test("dims a card and checks its mark under the label it is given", () => {
    const markup = render({
      dimmed: true,
      entry: loaded,
      markLabel: "Staged",
      marked: true,
    })

    expect(markup).toContain("is-viewed")
    expect(markup).toContain("Staged")
    expect(markup).toContain('aria-checked="true"')
  })

  test("labels a renamed file with both paths", () => {
    const renamed = file({
      status: "renamed",
      oldPath: "supabase/tests/old.sql",
      newPath: "supabase/tests/new.sql",
    })

    const text = render({ changed: renamed }).replace(/<[^>]+>/g, "")

    expect(text).toContain("supabase/tests/{old.sql → new.sql}")
  })

  test.each([
    { path: "image.png", isBinary: false, additions: 1, preview: false },
    { path: "image.png", isBinary: true, additions: 0, preview: true },
    { path: "image.svg", isBinary: false, additions: 1, preview: true },
    { path: "image.svg", isBinary: false, additions: 1201, preview: false },
  ])(
    "shows a load error in the preview frame for $path (binary: $isBinary, additions: $additions)",
    ({ path, isBinary, additions, preview }) => {
      const markup = render({
        changed: file({ additions, isBinary, newPath: path, oldPath: path }),
        entry: { state: "error", message: "Unable to read diff" },
        expanded: true,
      })

      expect(markup).toContain("Unable to read diff")
      expect(markup.includes('class="diff-binary-preview"')).toBe(preview)
    },
  )

  test.each([
    { state: "error", message: "Unable to read diff" },
    { state: "binary", oldBinary: null, newBinary: null },
  ] satisfies DiffEntry[])(
    "offers to show a file that grew large under a retained $state entry",
    (entry) => {
      const markup = render({ changed: file({ additions: 1201 }), entry })

      expect(markup).toContain("Show diff")
      expect(markup).not.toContain("Unable to read diff")
      expect(markup).not.toContain("Binary file changed")
    },
  )

  test.each([
    { oldPath: "image.png", newPath: "image.png", isBinary: true, sides: 2 },
    { oldPath: null, newPath: "image.png", isBinary: true, sides: 1 },
    { oldPath: "blob.bin", newPath: "blob.bin", isBinary: true, sides: 0 },
    { oldPath: "image.svg", newPath: "image.svg", isBinary: false, sides: 0 },
  ])(
    "paints the image frame for $oldPath → $newPath while the diff loads",
    ({ oldPath, newPath, isBinary, sides }) => {
      const markup = render({
        changed: file({ isBinary, newPath, oldPath }),
        entry: undefined,
      })

      expect(markup.split('class="diff-binary-image"').length - 1).toBe(sides)
    },
  )
})

describe("DiffFileRow in the document", () => {
  const window = new Window({ url: "http://localhost" })
  const replaced = {
    window,
    document: window.document,
    customElements: window.customElements,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    Document: window.Document,
    IntersectionObserver: window.IntersectionObserver,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    HTMLStyleElement: window.HTMLStyleElement,
    MutationObserver: window.MutationObserver,
    Node: window.Node,
    ResizeObserver: window.ResizeObserver,
    SVGElement: window.SVGElement,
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

  const lines = Array.from({ length: 30 }, (_, index) => `line ${index + 1}\n`)
  const longFile = {
    state: "loaded",
    data: {
      oldFile: { fileName: "src/index.ts", content: lines.join("") },
      newFile: {
        fileName: "src/index.ts",
        content: lines
          .map((line, index) => (index === 14 ? "changed\n" : line))
          .join(""),
      },
      ignoreWhitespace: false,
      stripTrailingCr: false,
    },
  } satisfies DiffEntry

  async function waitFor(condition: () => boolean) {
    for (let attempt = 0; attempt < 500 && !condition(); attempt++) {
      await act(async () => Bun.sleep(10))
    }
    expect(condition()).toBe(true)
  }

  // happy-dom never reports intersections, so each test says which cards meet the top edge and which are near.
  class TestIntersectionObserver {
    static observers: TestIntersectionObserver[] = []
    targets = new Set<HTMLElement>()
    callback: IntersectionObserverCallback
    options: IntersectionObserverInit
    constructor(
      callback: IntersectionObserverCallback,
      options: IntersectionObserverInit = {},
    ) {
      this.callback = callback
      this.options = options
      TestIntersectionObserver.observers.push(this)
    }
    observe(target: HTMLElement) {
      this.targets.add(target)
    }
    unobserve(target: HTMLElement) {
      this.targets.delete(target)
    }
    disconnect() {
      this.targets.clear()
    }
    static report(rootMargin: string, keys: string[]) {
      for (const observer of TestIntersectionObserver.observers) {
        if (observer.options.rootMargin !== rootMargin) {
          continue
        }
        const entries = [...observer.targets].map((target) => ({
          target,
          isIntersecting: keys.includes(target.dataset.fileKey ?? ""),
        }))
        observer.callback(
          entries as unknown as IntersectionObserverEntry[],
          observer as unknown as IntersectionObserver,
        )
      }
    }
  }
  const reportAtTop = (keys: string[], height = 600) =>
    act(() => TestIntersectionObserver.report(`0px 0px ${-height}px 0px`, keys))
  const reportNearby = (keys: string[]) =>
    act(() => TestIntersectionObserver.report("4000px 0px", keys))

  function testPanel() {
    const listeners = new Set<(event: { isVisible: boolean }) => void>()
    return {
      onDidVisibilityChange: (
        listener: (event: { isVisible: boolean }) => void,
      ) => {
        listeners.add(listener)
        return { dispose: () => listeners.delete(listener) }
      },
      show: () =>
        act(() => {
          for (const listener of listeners) {
            listener({ isVisible: true })
          }
        }),
    }
  }
  const noPanel = testPanel()
  const scrolled = (scroller: HTMLElement) =>
    act(() => {
      scroller.dispatchEvent(new window.Event("scroll") as unknown as Event)
    })

  const noExpansions = new Set<string>()
  const keyOf = (file: ChangedFile) => file.newPath!
  const neverFolded = () => false

  function List({
    allExpanded = noExpansions,
    files,
    layout = "wide",
    heights = new Map(),
    isFolded = neverFolded,
    isNarrow = false,
    onScroller = () => {},
    panel = noPanel,
    request = () => {},
    shouldLoad = () => true,
  }: {
    allExpanded?: ReadonlySet<string>
    files: ChangedFile[]
    layout?: "wide" | "drawer"
    heights?: ReadonlyMap<string, number>
    isFolded?: (file: ChangedFile) => boolean
    isNarrow?: boolean
    onScroller?: (scroller: ReturnType<typeof useDiffScroller>) => void
    panel?: ReturnType<typeof testPanel>
    request?: (files: ChangedFile[]) => void
    shouldLoad?: (file: ChangedFile) => boolean
  }) {
    const scroller = useDiffScroller({
      allExpanded,
      expanded: noExpansions,
      files,
      hasNotice: false,
      isFolded,
      isNarrow,
      keyOf,
      layoutKey:
        layout === "drawer" ? "drawer"
        : isNarrow ? "narrow"
        : "wide",
      panel: panel as unknown as Parameters<typeof useDiffScroller>[0]["panel"],
      request,
      resetKey: "worktree",
      shouldLoad,
      split: true,
      wrap: false,
    })
    // happy-dom does not lay out the scroll box or the positioned slots.
    const { setScroller, observeCard } = scroller
    const slotPadding = Number.parseFloat(
      scroller.stackStyle["--diff-slot-padding"],
    )
    const foldedHeight = isNarrow ? 35 : 48
    const observeScroller = useCallback(
      (element: HTMLDivElement) => {
        Object.defineProperties(element, {
          offsetHeight: { value: 600 },
          offsetWidth: { value: 800 },
          clientHeight: { value: 600, configurable: true },
          scrollHeight: { value: 1_000_000, configurable: true },
        })
        return setScroller(element)
      },
      [setScroller],
    )
    const observeSlot = useCallback(
      (slot: HTMLDivElement) => {
        Object.defineProperties(slot, {
          offsetTop: { get: () => Number.parseFloat(slot.style.top) || 0 },
          offsetHeight: {
            get: () =>
              (slot.firstElementChild as HTMLElement).offsetHeight +
              Number.parseFloat(
                slot.parentElement!.style.getPropertyValue(
                  "--diff-slot-padding",
                ),
              ),
          },
        })
        return observeCard(slot)
      },
      [observeCard],
    )
    onScroller(scroller)
    return (
      <div
        className={layout}
        data-active-key={scroller.activeKey}
        key={layout}
        ref={observeScroller}
      >
        <div style={scroller.stackStyle}>
          {scroller.items.map(({ file: { newPath }, index, top }) => (
            <div
              className="diff-file-slot"
              style={{ top }}
              data-file-key={newPath}
              key={newPath}
              ref={observeSlot}
            >
              <button
                data-height={
                  (heights.get(newPath!) ??
                    (isFolded(files[index - 1]) ? foldedHeight : 100)) -
                  slotPadding
                }
                data-index={index}
                ref={(node) => {
                  if (node) {
                    Object.defineProperty(node, "offsetHeight", {
                      configurable: true,
                      get: () => Number(node.dataset.height),
                    })
                  }
                  scroller.measure(node)
                }}
              >
                {newPath}
              </button>
            </div>
          ))}
        </div>
      </div>
    )
  }

  async function mounted(
    run: (root: Root, scroller: HTMLElement) => Promise<void>,
  ) {
    const previous = globalThis.IntersectionObserver
    globalThis.IntersectionObserver =
      TestIntersectionObserver as unknown as typeof IntersectionObserver
    TestIntersectionObserver.observers = []
    const container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)
    try {
      await run(root, container)
    } finally {
      await act(() => root.unmount())
      container.remove()
      globalThis.IntersectionObserver = previous
    }
  }

  test("tracks the top file when a tall scroller resizes to a wide one", async () => {
    const previous = globalThis.ResizeObserver
    const resize = new Map<
      ResizeObserver,
      { target: Element; notify: () => void }
    >()
    globalThis.ResizeObserver = class extends previous {
      #notify

      constructor(callback: ResizeObserverCallback) {
        super(callback)
        this.#notify = () => callback([], this)
      }

      observe(target: Element) {
        if (!resize.has(this)) {
          resize.set(this, { target, notify: this.#notify })
        }
      }

      disconnect() {
        resize.delete(this)
      }
    }
    try {
      await mounted(async (root, container) => {
        const files = ["a", "b", "c"].map((newPath) => file({ newPath }))
        await act(() => root.render(<List files={files} />))
        const scroller = container.firstElementChild as HTMLElement
        const reportResize = () => {
          for (const { target, notify } of resize.values()) {
            if (target === scroller) notify()
          }
        }
        let height = 600
        Object.defineProperties(scroller, {
          clientHeight: { get: () => height },
          clientWidth: { value: 400 },
        })
        reportResize()
        await reportAtTop(["b"], height)
        expect(scroller.dataset.activeKey).toBe("b")

        height = 240
        reportResize()
        await reportAtTop(["c"], height)
        expect(scroller.dataset.activeKey).toBe("c")
      })
      expect(resize.size).toBe(0)
    } finally {
      globalThis.ResizeObserver = previous
    }
  })

  test("keeps the top file and its in-card offset when a refresh inserts a file above it", async () => {
    await mounted(async (root, container) => {
      const files = ["b", "c", "d", "e"].map((newPath) => file({ newPath }))
      await act(() => root.render(<List files={files} />))
      const scroller = container.firstElementChild as HTMLElement
      scroller.scrollTop = 225
      await reportAtTop(["d"])

      await act(() =>
        root.render(<List files={[file({ newPath: "a" }), ...files]} />),
      )

      expect(scroller.scrollTop).toBe(325)
    })
  })

  test("keeps a folded card the reader was inside at the top", async () => {
    await mounted(async (root, container) => {
      const files = ["a", "b", "c"].map((newPath) => file({ newPath }))
      let anchorAt: (key: string) => void = () => {}
      const onScroller = (scroller: ReturnType<typeof useDiffScroller>) => {
        anchorAt = scroller.anchorAt
      }
      await act(() =>
        root.render(
          <List
            files={files}
            heights={new Map([["b", 2000]])}
            onScroller={onScroller}
          />,
        ),
      )
      const scroller = container.firstElementChild as HTMLElement
      scroller.scrollTop = 1500
      await reportAtTop(["b"])

      anchorAt("b")
      await act(() =>
        root.render(
          <List
            files={files}
            isFolded={(file) => keyOf(file) === "b"}
            onScroller={onScroller}
          />,
        ),
      )

      expect(scroller.scrollTop).toBe(100)
    })
  })

  test("keeps the file being read and its in-card offset when cards above change height for another layout", async () => {
    await mounted(async (root, container) => {
      const files = ["a", "b", "c", "d"].map((newPath) => file({ newPath }))
      let holdPlace = () => {}
      const onScroller = (scroller: ReturnType<typeof useDiffScroller>) => {
        holdPlace = scroller.holdPlace
      }
      await act(() =>
        root.render(<List files={files} onScroller={onScroller} />),
      )
      const scroller = container.firstElementChild as HTMLElement
      const heights = new Map<string, number>()
      scroller.scrollTop = 250
      await reportAtTop(["c"])

      holdPlace()
      heights.set("a", 300).set("b", 500)
      await act(() =>
        root.render(
          <List files={files} heights={heights} onScroller={onScroller} />,
        ),
      )

      expect(scroller.scrollTop).toBe(850)
    })
  })

  test("asks for the near diffs, the one being read and those below it first", async () => {
    await mounted(async (root) => {
      const files = ["a", "b", "c", "d", "e", "f"].map((newPath) =>
        file({ newPath }),
      )
      const requested: string[][] = []
      await act(() =>
        root.render(
          <List
            files={files}
            request={(next) => requested.push(next.map((f) => f.newPath!))}
            shouldLoad={(next) => next.newPath !== "d"}
          />,
        ),
      )
      await reportNearby(["b", "c", "d", "e"])
      await reportAtTop(["b", "c"])

      expect(requested.at(-1)).toEqual(["c", "e", "b"])
    })
  })

  test("puts a scroller mounted for another layout on the card being read", async () => {
    await mounted(async (root, container) => {
      const files = ["a", "b", "c", "d"].map((newPath) => file({ newPath }))
      await act(() => root.render(<List files={files} />))
      const wide = container.firstElementChild as HTMLElement
      wide.scrollTop = 230
      await reportAtTop(["c"])
      await scrolled(wide)

      await act(() => root.render(<List files={files} layout="drawer" />))
      const drawer = container.firstElementChild as HTMLElement
      expect(drawer).not.toBe(wide)

      expect(drawer.scrollTop).toBe(230)
    })
  })

  test("brings a tab back to its offset on the scroller of the current layout", async () => {
    await mounted(async (root, container) => {
      const files = ["a", "b", "c", "d"].map((newPath) => file({ newPath }))
      const panel = testPanel()
      await act(() => root.render(<List files={files} panel={panel} />))
      await act(() =>
        root.render(<List files={files} layout="drawer" panel={panel} />),
      )
      const drawer = container.firstElementChild as HTMLElement
      drawer.scrollTop = 140
      await scrolled(drawer)

      drawer.scrollTop = 0
      await panel.show()

      expect(drawer.scrollTop).toBe(140)
    })
  })

  test("scrolls to a file in a list that arrived after the scroller was first measured", async () => {
    await mounted(async (root, container) => {
      let scroller: ReturnType<typeof useDiffScroller> | undefined
      const onScroller = (next: ReturnType<typeof useDiffScroller>) => {
        scroller = next
      }
      let measuredScrollHeight: number | undefined
      await act(async () => {
        flushSync(() =>
          root.render(<List files={[]} onScroller={onScroller} />),
        )
        const element = container.firstElementChild as HTMLElement
        Object.defineProperty(element, "scrollHeight", {
          get: () => {
            measuredScrollHeight =
              element.querySelectorAll("[data-file-key]").length * 100
            return measuredScrollHeight
          },
        })
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        )
      })
      expect(measuredScrollHeight).toBe(0)

      const files = ["a", "b", "c", "d"].map((newPath) => file({ newPath }))
      await act(() =>
        root.render(<List files={files} onScroller={onScroller} />),
      )
      const element = container.firstElementChild as HTMLElement
      await act(() => scroller!.scrollToFile(files[2]))

      await waitFor(() => element.scrollTop === 200)
    })
  })

  test("keeps the tenth file at the top through late card resizes until the user scrolls or focuses another card", async () => {
    const frame = () =>
      new Promise<void>((done) => requestAnimationFrame(() => done()))
    await mounted(async (root, container) => {
      const files = Array.from({ length: 11 }, (_, i) =>
        file({ newPath: String(i) }),
      )
      let view!: ReturnType<typeof useDiffScroller>
      const heights = new Map<string, number>()
      const draw = () =>
        act(() =>
          root.render(
            <List
              files={files}
              heights={heights}
              onScroller={(next) => {
                view = next
              }}
            />,
          ),
        )
      await draw()
      const element = container.firstElementChild as HTMLElement
      const cards = element.querySelectorAll<HTMLElement>("[data-file-key]")
      const resize = async (index: number, height: number) => {
        heights.set(String(index), height)
        await draw()
        await frame()
      }
      await act(() => view.scrollToFile(files[9]))
      await waitFor(() => element.scrollTop === 900)
      await resize(7, 32)
      expect(element.scrollTop).toBe(cards[9].offsetTop)
      await resize(7, 500)
      await resize(8, 300)
      expect(element.scrollTop).toBe(cards[9].offsetTop)

      element.dispatchEvent(new window.Event("wheel") as unknown as Event)
      element.scrollTop -= 150
      const userPosition = element.scrollTop
      await scrolled(element)
      await resize(8, 600)
      expect(element.scrollTop).toBe(userPosition)

      await act(() => view.scrollToFile(files[9]))
      await waitFor(() => element.scrollTop === cards[9].offsetTop)
      cards[10].tabIndex = 0
      await act(() => cards[10].focus())
      element.scrollTop = cards[10].offsetTop
      const focusedPosition = element.scrollTop
      await scrolled(element)
      await resize(8, 250)
      expect(element.scrollTop).toBe(focusedPosition)
    })
  })

  test("mounts only nearby files and keeps a focused card through a distant jump and tab detachment", async () => {
    await mounted(async (root, container) => {
      const files = Array.from({ length: 7051 }, (_, index) =>
        file({ newPath: String(index) }),
      )
      const panel = testPanel()
      let view!: ReturnType<typeof useDiffScroller>
      await act(() =>
        root.render(
          <List
            files={files}
            panel={panel}
            onScroller={(next) => {
              view = next
            }}
          />,
        ),
      )
      const scroller = container.firstElementChild as HTMLElement
      const mountedKeys = () =>
        [...scroller.querySelectorAll<HTMLElement>("[data-file-key]")].map(
          (slot) => slot.dataset.fileKey,
        )
      expect(mountedKeys().length).toBeLessThan(30)
      expect(mountedKeys()).not.toContain("6500")
      const first = scroller.querySelector<HTMLButtonElement>(
        "[data-file-key='0'] button",
      )!
      await act(() => first.focus())
      const results: string[] = []
      await act(() =>
        view.scrollToFile(files[6500], (result) => results.push(result)),
      )
      await waitFor(() => scroller.scrollTop > 0)
      await scrolled(scroller)
      await waitFor(
        () => mountedKeys().includes("6500") && results.includes("settled"),
      )
      expect(mountedKeys().length).toBeLessThanOrEqual(30)
      expect(document.activeElement).toBe(first)

      await scrolled(scroller)
      const offset = scroller.scrollTop
      const before = mountedKeys()
      container.remove()
      scroller.scrollTop = 0
      await scrolled(scroller)
      expect(mountedKeys()).toEqual(before)
      document.body.append(container)
      await panel.show()
      expect(scroller.scrollTop).toBe(offset)
      expect(mountedKeys()).toEqual(before)
    })
  })

  test("observes card height changes again after reattaching the tab", async () => {
    const original = window.ResizeObserver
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
              borderBoxSize: [
                { blockSize: height, inlineSize: node.offsetWidth },
              ],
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
    try {
      await mounted(async (root, container) => {
        const panel = testPanel()
        const files = ["a", "b"].map((newPath) => file({ newPath }))
        await act(() => root.render(<List files={files} panel={panel} />))
        const first = container.querySelector<HTMLElement>("[data-index='1']")!
        const second = container.querySelector<HTMLElement>(
          "[data-file-key='b']",
        )!
        expect(second.style.top).toBe("100px")
        expect(reports.has(first)).toBe(true)

        container.remove()
        await act(() => reports.get(first)?.(0))
        expect(reports.has(first)).toBe(false)
        document.body.append(container)
        await panel.show()
        expect(reports.has(first)).toBe(true)

        await act(() => {
          first.dataset.height = "288"
          reports.get(first)?.(288)
        })
        expect(second.style.top).toBe("300px")
      })
    } finally {
      Object.defineProperty(window, "ResizeObserver", {
        configurable: true,
        value: original,
      })
    }
  })

  test("keeps the previous and next folded files in the tab order around a distant focused file", async () => {
    await mounted(async (root, container) => {
      const files = Array.from({ length: 100 }, (_, index) =>
        file({ newPath: String(index) }),
      )
      await act(() => root.render(<List files={files} isFolded={() => true} />))
      const scroller = container.firstElementChild as HTMLElement
      const slot = (key: number) =>
        scroller.querySelector<HTMLElement>(`[data-file-key="${key}"]`)
      const focused = slot(4)!
      const button = focused.querySelector("button")!
      await act(() => button.focus())

      scroller.scrollTop = 48 * 50
      await scrolled(scroller)

      expect(document.activeElement).toBe(button)
      expect(
        focused.previousElementSibling?.getAttribute("data-file-key"),
      ).toBe("3")
      expect(focused.nextElementSibling?.getAttribute("data-file-key")).toBe(
        "5",
      )
      expect(slot(6)).toBeNull()
      expect(slot(50)).not.toBeNull()
    })
  })

  test("restores a full line after remounting the same diff", async () => {
    await mounted(async (root, container) => {
      const expansions = new Map()
      const longLine = "x".repeat(1200)
      const entry = {
        ...loaded,
        data: {
          ...loaded.data,
          newFile: { ...loaded.data.newFile, content: longLine + "\n" },
        },
      }
      const control = () =>
        container
          .querySelector("diffs-container")
          ?.shadowRoot?.querySelector<HTMLButtonElement>("[data-expand-line]")
      const line = () =>
        container
          .querySelector("diffs-container")
          ?.shadowRoot?.querySelector(
            "[data-line][data-line-type='change-addition']",
          )
      await act(() => root.render(row({ entry, expansions })))
      await waitFor(() => Boolean(control()))
      await act(() => control()!.click())
      await waitFor(() => line()?.textContent === longLine)

      await act(() => root.render(null))
      await act(() => root.render(row({ entry, expansions })))
      await waitFor(() => line()?.textContent === longLine)
      expect(control()).toBeNull()

      const changed = {
        ...entry,
        data: {
          ...entry.data,
          newFile: { ...entry.data.newFile, content: "y" + longLine + "\n" },
        },
      }
      await act(() => root.render(null))
      await act(() => root.render(row({ entry: changed, expansions })))
      await waitFor(() => Boolean(control()))
    })
  }, 20_000)

  test("keeps the scroll offset inside a card when all its lines expand", async () => {
    await mounted(async (root, container) => {
      const files = ["a", "b", "c"].map((newPath) => file({ newPath }))
      await act(() => root.render(<List files={files} />))
      const scroller = container.firstElementChild as HTMLElement
      scroller.scrollTop = 150
      await scrolled(scroller)
      await reportAtTop(["b"])
      await act(async () => Bun.sleep(175))
      await act(() =>
        root.render(
          <List
            files={files}
            allExpanded={new Set(["b"])}
            heights={new Map([["b", 1200]])}
          />,
        ),
      )
      expect(scroller.scrollTop).toBe(150)
      expect(
        scroller.querySelector<HTMLElement>("[data-file-key='c']")?.offsetTop,
      ).toBe(1300)
    })
  })

  test.each([
    { layout: "wide", isNarrow: false, slotHeight: 48 },
    { layout: "narrow", isNarrow: true, slotHeight: 35 },
  ])(
    "uses $layout folded heights for mounted and unmounted files",
    async ({ isNarrow, slotHeight }) => {
      await mounted(async (root, container) => {
        const files = Array.from({ length: 1000 }, (_, index) =>
          file({ newPath: String(index) }),
        )
        let view!: ReturnType<typeof useDiffScroller>
        const onScroller = (next: typeof view) => {
          view = next
        }
        await act(() =>
          root.render(
            <List files={files} isNarrow={isNarrow} onScroller={onScroller} />,
          ),
        )
        const uncollapsed = Number.parseFloat(view.stackStyle.height!.slice(5))
        expect(uncollapsed).toBeGreaterThan(slotHeight * files.length)
        await act(() =>
          root.render(
            <List
              files={files}
              isFolded={() => true}
              isNarrow={isNarrow}
              onScroller={onScroller}
            />,
          ),
        )
        expect(view.stackStyle.height).toContain(
          `calc(${slotHeight * files.length}px`,
        )
        expect(view.items[1]?.top).toBe(slotHeight)
        expect(container.querySelector("[data-file-key='999']")).toBeNull()
        await act(() =>
          root.render(
            <List files={files} isNarrow={isNarrow} onScroller={onScroller} />,
          ),
        )
        expect(Number.parseFloat(view.stackStyle.height!.slice(5))).toBe(
          uncollapsed,
        )
      })
    },
  )

  test("keeps the same folded file at the top when the mounted list changes width", async () => {
    await mounted(async (root, container) => {
      const files = ["a", "b"].map((newPath) => file({ newPath }))
      const isFolded = () => true
      const measuredWideHeight = 49
      const draw = (isNarrow: boolean) =>
        act(() =>
          root.render(
            <List
              files={files}
              isFolded={isFolded}
              isNarrow={isNarrow}
              heights={
                isNarrow ? undefined : new Map([["a", measuredWideHeight]])
              }
            />,
          ),
        )

      await draw(false)
      const scroller = container.firstElementChild as HTMLElement
      const second = scroller.querySelector<HTMLElement>("[data-file-key='b']")!
      const reportTopFile = () =>
        reportAtTop([scroller.scrollTop < second.offsetTop ? "a" : "b"])
      expect(second.offsetTop).toBe(measuredWideHeight)
      scroller.scrollTop = 40
      await scrolled(scroller)
      await reportTopFile()
      expect(scroller.dataset.activeKey).toBe("a")

      await draw(true)
      expect(container.firstElementChild).toBe(scroller)
      expect(second.offsetTop).toBe(35)
      await reportTopFile()
      expect(scroller.dataset.activeKey).toBe("a")

      await draw(false)
      expect(second.offsetTop).toBe(measuredWideHeight)
      await reportTopFile()
      expect(scroller.dataset.activeKey).toBe("a")
    })
  })

  test("restores the manually unfolded lines of a gap after a file remounts", async () => {
    await mounted(async (root, container) => {
      const expansions = new Map()
      const shadow = () =>
        container.querySelector("diffs-container")?.shadowRoot
      const lines = () =>
        Array.from(
          shadow()?.querySelectorAll("[data-line]") ?? [],
          (line) => line.textContent,
        )
      const draw = () =>
        act(() => root.render(row({ entry: longFile, expansions })))
      await draw()
      await waitFor(() => lines().length > 0)
      const folded = lines()
      const unfoldGap = shadow()!.querySelector<HTMLButtonElement>(
        "[data-expand-button]",
      )!
      await act(() => unfoldGap.click())
      await waitFor(() => lines().length > folded.length)
      const unfolded = lines()

      await act(() => root.render(null))
      await draw()
      await waitFor(() => lines().length === unfolded.length)
      expect(lines()).toEqual(unfolded)
      expect(
        container.querySelector('[aria-label="Collapse unchanged lines"]'),
      ).not.toBeNull()
    })
  }, 20_000)

  test("offers to collapse a gap unfolded on its own through the panel, which folds it back", async () => {
    const container = window.document.createElement("div")
    window.document.body.append(container)
    const root = createRoot(container as unknown as HTMLElement)
    const view = () =>
      container.querySelector("diffs-container")?.shadowRoot ?? null
    const shownLines = () => view()?.querySelectorAll("[data-line]").length ?? 0
    const toggle = (label: string) =>
      container.querySelector(`button[aria-label="${label}"]`)
    const calls: string[] = []
    const tracked = {
      ...actions,
      onCollapseUnchanged: () => calls.push("collapse"),
      onExpandAll: () => calls.push("expand"),
    }

    const expansions = new Map()
    await act(() =>
      root.render(row({ actions: tracked, entry: longFile, expansions })),
    )
    await waitFor(() => shownLines() > 0)
    const folded = shownLines()
    expect(toggle("Expand all lines")).not.toBeNull()

    const unfoldGap = view()?.querySelector("[data-expand-button]")
    await act(() => (unfoldGap as unknown as HTMLElement).click())
    await waitFor(() => toggle("Collapse unchanged lines") !== null)
    await waitFor(() => shownLines() > folded)
    await act(() =>
      (toggle("Collapse unchanged lines") as unknown as HTMLElement).click(),
    )
    expect(calls).toEqual(["collapse"])
    expect(toggle("Expand all lines")).not.toBeNull()

    await act(() =>
      root.render(
        row({
          actions: tracked,
          entry: longFile,
          expansions,
          viewGeneration: 1,
        }),
      ),
    )
    await waitFor(() => shownLines() === folded)
    expect(toggle("Expand all lines")).not.toBeNull()

    await act(() => root.unmount())
    container.remove()
  }, 20_000)
})
