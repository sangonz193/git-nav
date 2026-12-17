import { expect, test } from "bun:test"
import type { DockviewPanelApi } from "dockview-react"
import { Window } from "happy-dom"
import { act } from "react"
import { createRoot } from "react-dom/client"

import { FileTree } from "./diff-file-tree"
import type { FileTreeSection } from "./diff-file-tree-state"
import { useFileTreeFolds } from "./use-file-tree-folds"
import { fileTree } from "./diff-files"
import { fileName } from "./diff-panel-state"

function listedFiles(paths: string[]) {
  return fileTree(
    paths.map((path) => ({
      oldOid: null,
      newOid: null,
      oldPath: path,
      newPath: path,
      status: "modified",
      additions: 1,
      deletions: 1,
      isBinary: false,
      splitRows: 1,
      unifiedRows: 2,
      hunkRows: 1,
    })),
  )
}

async function withFileTree(
  run: (fixture: {
    render: (paths: string[], activeKey?: string) => Promise<void>
    folds: () => ReturnType<typeof useFileTreeFolds>
    scroller: () => HTMLDivElement
    rootElement: HTMLElement
    resize: (element: HTMLElement, height?: number) => void
    setVisible: (isVisible: boolean) => void
  }) => Promise<void>,
) {
  const window = new Window({ url: "http://localhost" })
  const resize = new Map<HTMLElement, (height: number) => void>()
  Object.defineProperty(window, "ResizeObserver", {
    value: class {
      #notify

      constructor(
        callback: (
          entries: Pick<ResizeObserverEntry, "target" | "borderBoxSize">[],
        ) => void,
      ) {
        this.#notify = callback
      }

      observe(element: HTMLElement) {
        resize.set(element, (height) =>
          this.#notify([
            {
              target: element,
              borderBoxSize: [
                { blockSize: height, inlineSize: element.offsetWidth },
              ],
            },
          ]),
        )
      }

      unobserve(element: HTMLElement) {
        resize.delete(element)
      }

      disconnect() {}
    },
  })
  Object.defineProperties(window.HTMLElement.prototype, {
    offsetHeight: {
      get(this: HTMLElement) {
        if (!this.isConnected) {
          return 0
        }
        return this.classList.contains("diff-file-tree") ? 300 : 30
      },
    },
    offsetWidth: { get: () => 300 },
  })
  const globals = {
    window,
    document: window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const previous = Object.keys(globals).map(
    (name) =>
      [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value,
    })
  }
  let folds: ReturnType<typeof useFileTreeFolds> | undefined
  function ListedTree({
    activeKey,
    sections,
  }: {
    activeKey: string | null
    sections: FileTreeSection[]
  }) {
    folds = useFileTreeFolds(sections)
    return (
      <FileTree
        activeKey={activeKey}
        api={api}
        folds={folds}
        keyOf={fileName}
        onSelect={() => {}}
        sections={sections}
      />
    )
  }
  const rootElement = document.body.appendChild(document.createElement("div"))
  const root = createRoot(rootElement)
  const listeners = new Set<(event: { isVisible: boolean }) => void>()
  const api = {
    onDidVisibilityChange(listener: (event: { isVisible: boolean }) => void) {
      listeners.add(listener)
      return { dispose: () => listeners.delete(listener) }
    },
  } as unknown as DockviewPanelApi
  try {
    await run({
      render: async (paths, activeKey) => {
        await act(() =>
          root.render(
            <ListedTree
              activeKey={activeKey ?? null}
              sections={[{ key: "staged", files: listedFiles(paths) }]}
            />,
          ),
        )
      },
      folds: () => folds!,
      scroller: () =>
        rootElement.querySelector<HTMLDivElement>(".diff-file-tree")!,
      rootElement,
      resize: (element, height = element.offsetHeight) =>
        resize.get(element)?.(height),
      setVisible: (isVisible) => {
        for (const listener of listeners) {
          listener({ isVisible })
        }
      },
    })
  } finally {
    await act(() => root.unmount())
    await window.close()
    for (const [name, descriptor] of previous) {
      if (descriptor) {
        Object.defineProperty(globalThis, name, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, name)
      }
    }
  }
}

test("retains the rendered window and restores scroll before a reattached tab is measured", async () => {
  await withFileTree(
    async ({ render, scroller, rootElement, resize, setVisible }) => {
      const paths = Array.from(
        { length: 100 },
        (_, index) => `file-${String(index).padStart(2, "0")}`,
      )
      await render(paths)
      const tree = scroller()
      await act(() => {
        tree.scrollTop = 1200
        tree.dispatchEvent(new window.Event("scroll"))
      })
      const renderedPaths = () =>
        [...tree.querySelectorAll(".diff-file .truncate")].map(
          (row) => row.textContent,
        )
      const before = renderedPaths()
      expect(before).toContain("file-40")
      expect(before).not.toContain("file-01")

      await act(() => {
        rootElement.remove()
        setVisible(false)
        tree.scrollTop = 0
        resize(tree)
      })
      expect(renderedPaths()).toEqual(before)

      document.body.append(rootElement)
      setVisible(true)
      expect(tree.scrollTop).toBe(1200)
      expect(renderedPaths()).toEqual(before)

      await render(paths, "file-02")
      expect(tree.scrollTop).toBe(1200)
      expect(renderedPaths()).not.toContain("file-02")
      await render(paths, "file-40")
      expect(tree.querySelector(".is-selected .truncate")?.textContent).toBe(
        "file-40",
      )
    },
  )
})

test("measures row resizes after a tab is detached and shown again", async () => {
  await withFileTree(
    async ({ render, scroller, rootElement, resize, setVisible }) => {
      await render(["a.ts", "b.ts"])
      const first =
        scroller().querySelector<HTMLDivElement>('[data-index="0"]')!
      const second =
        scroller().querySelector<HTMLDivElement>('[data-index="1"]')!
      expect(second.style.top).toBe("38px")

      await act(() => {
        rootElement.remove()
        setVisible(false)
        resize(first)
      })
      await act(() => {
        document.body.append(rootElement)
        setVisible(true)
      })

      await act(() => resize(first, 60))
      expect(second.style.top).toBe("68px")
    },
  )
})

test("keeps a listed folder folded and resets it when a worktree switch removes it", async () => {
  await withFileTree(async ({ render, scroller }) => {
    await render(["src/a.ts"])
    const folder = () =>
      scroller().querySelector<HTMLButtonElement>(".diff-folder-button")!
    await act(() => folder().click())
    await render(["src/b.ts"])
    expect(folder().getAttribute("aria-expanded")).toBe("false")

    await render([])
    await render(["src/b.ts"])
    expect(folder().getAttribute("aria-expanded")).toBe("true")
  })
})

test("collapses every folder at once, and a reopened folder keeps its subfolders folded", async () => {
  await withFileTree(async ({ folds, render, scroller }) => {
    await render(["src/lib/a.ts", "src/b.ts"])
    const folders = () =>
      [
        ...scroller().querySelectorAll<HTMLButtonElement>(
          ".diff-folder-button",
        ),
      ].map(
        (folder) =>
          `${folder.textContent} ${folder.getAttribute("aria-expanded")}`,
      )
    expect(folds().allExpanded).toBe(true)

    await act(() => folds().collapseAll())
    expect(folders()).toEqual(["src+2−2 false"])
    expect(folds().allCollapsed).toBe(true)

    await act(() =>
      scroller()
        .querySelector<HTMLButtonElement>(".diff-folder-button")!
        .click(),
    )
    expect(folders()).toEqual(["src+2−2 true", "lib+1−1 false"])
    expect(folds().allCollapsed).toBe(false)

    await act(() => folds().expandAll())
    expect(folders()).toEqual(["src+2−2 true", "lib+1−1 true"])
  })
})

test("counts folders hidden by collapsed parents as collapsed", async () => {
  await withFileTree(async ({ folds, render }) => {
    await render(["src/lib/nested/a.ts", "src/b.ts", "src-other/c.ts"])
    await act(() => folds().toggle("tree:staged:src"))
    expect(folds().allCollapsed).toBe(false)

    await act(() => folds().toggle("tree:staged:src-other"))
    expect(folds().allCollapsed).toBe(true)
  })
})

test("treats a flat file list without folders as neither expanded nor collapsed", async () => {
  await withFileTree(async ({ folds, render }) => {
    await render(["a.ts", "b.ts"])
    expect(folds().hasFolders).toBe(false)
    expect(folds().allExpanded).toBe(false)
    expect(folds().allCollapsed).toBe(false)
  })
})
