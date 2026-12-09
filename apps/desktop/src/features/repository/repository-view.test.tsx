import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Window } from "happy-dom"
import { act } from "react"
import { createRoot } from "react-dom/client"

import { REPOSITORY_LAYOUT_VERSION } from "../../lib/repository-layout"
import { RepositoryView } from "./repository-view"

const home = "/code/app"
const worktree = "/code/app-fix"

const storedLayout = {
  version: REPOSITORY_LAYOUT_VERSION,
  layout: {
    grid: {
      root: {
        type: "branch",
        data: [
          {
            type: "leaf",
            data: { id: "1", views: ["graph"], activeView: "graph" },
            size: 900,
          },
        ],
        size: 700,
      },
      height: 700,
      width: 900,
      orientation: "HORIZONTAL",
    },
    panels: {
      graph: {
        id: "graph",
        contentComponent: "graph",
        tabComponent: "graph",
        params: { name: "app", path: home },
        title: "Graph",
      },
    },
  },
}

describe("RepositoryView in the document", () => {
  let projectLayout = () => Response.json({ path: home, layout: storedLayout })
  const window = new Window({ url: "http://localhost" })
  const replaced = {
    window,
    document: window.document,
    localStorage: window.localStorage,
    navigator: window.navigator,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    Document: window.Document,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    MutationObserver: window.MutationObserver,
    Node: window.Node,
    ResizeObserver: window.ResizeObserver,
    SVGElement: window.SVGElement,
    // Commands the restore does not wait on never answer, so the panels stay loading.
    fetch: (url: string) =>
      url === "/api/project_layout" ? Promise.resolve(projectLayout())
      : url === "/api/resolve_revision" ? Promise.resolve(Response.json(null))
      : url === "/api/project_by_id" ?
        Promise.resolve(
          Response.json({ id: "app", name: "app", path: home, worktrees: [] }),
        )
      : new Promise(() => undefined),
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

  async function openWorktree(
    checkTabs?: (container: HTMLElement) => Promise<void>,
  ) {
    const container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)
    const tabLabels = () =>
      Array.from(container.querySelectorAll(".dv-tab"), (tab) =>
        tab.textContent.trim(),
      )
    let insertedTabLabels: string[] | undefined
    // Records the tabs before React runs again, which is what the first frame paints.
    const observer = new MutationObserver(() => {
      const labels = tabLabels()
      if (!insertedTabLabels && labels.length > 0) insertedTabLabels = labels
    })
    observer.observe(container, { childList: true, subtree: true })
    let shown = false

    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <RepositoryView
            onCloseRepository={() => undefined}
            onOpenedRepositoryShown={() => {
              shown = true
            }}
            openedRepository={{ project: "app", worktree }}
            project="app"
            registerLayoutFlush={() => () => undefined}
          />
        </QueryClientProvider>,
      )
    })
    for (let attempt = 0; attempt < 500 && !shown; attempt++) {
      await act(async () => Bun.sleep(10))
    }
    observer.disconnect()
    const shownTabLabels = tabLabels()

    try {
      await checkTabs?.(container)
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
    return { insertedTabLabels, shownTabLabels }
  }

  test("inserts the restored tabs, and the opened worktree's tab missing from them, already labelled", async () => {
    projectLayout = () => Response.json({ path: home, layout: storedLayout })

    expect(await openWorktree()).toEqual({
      insertedTabLabels: ["Graph", "Graph"],
      shownTabLabels: ["Graph", "Graph"],
    })
  })

  test("inserts the fallback tab already labelled when there is no saved layout", async () => {
    projectLayout = () => Response.json({ path: home, layout: null })

    expect(await openWorktree()).toEqual({
      insertedTabLabels: ["Graph"],
      shownTabLabels: ["Graph"],
    })
  })

  test("inserts the fallback tab already labelled when the saved layout cannot load", async () => {
    projectLayout = () => new Response("unreadable", { status: 500 })

    expect(await openWorktree()).toEqual({
      insertedTabLabels: ["Graph"],
      shownTabLabels: ["Graph"],
    })
  })

  test("a phone tab stays inactive through a canceled touch and activates on tap", async () => {
    projectLayout = () => Response.json({ path: home, layout: storedLayout })
    window.happyDOM.setViewport({ width: 390 })
    window.happyDOM.settings.navigator.maxTouchPoints = 1
    try {
      await openWorktree(async (container) => {
        const tab = container.querySelector(".dv-inactive-tab")!
        const label = tab.querySelector(".dv-default-tab-content")!
        const dispatch = (target: Element, type: string) =>
          act(() => {
            target.dispatchEvent(
              new window.PointerEvent(type, {
                bubbles: true,
                cancelable: true,
                pointerId: 1,
                pointerType: "touch",
              }) as unknown as Event,
            )
          })

        await dispatch(label, "pointerdown")
        expect(tab.getAttribute("aria-selected")).toBe("false")
        await dispatch(label, "pointercancel")
        expect(tab.getAttribute("aria-selected")).toBe("false")

        await dispatch(tab, "pointerdown")
        await dispatch(tab, "pointerup")
        expect(tab.getAttribute("aria-selected")).toBe("false")
        await dispatch(tab, "click")
        expect(tab.getAttribute("aria-selected")).toBe("true")
      })
    } finally {
      window.happyDOM.settings.navigator.maxTouchPoints = 0
      window.happyDOM.setViewport({ width: 1024 })
    }
  })
})
