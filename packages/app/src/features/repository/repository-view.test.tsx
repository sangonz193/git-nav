import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  jest,
  spyOn,
  test,
} from "bun:test"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { emit } from "@tauri-apps/api/event"
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks"
import type { DockviewApi } from "dockview-react"
import { Window } from "happy-dom"
import { act, Activity, Fragment, StrictMode } from "react"
import { createPortal } from "react-dom"
import { createRoot } from "react-dom/client"

import * as theme from "../../components/theme-provider"
import * as preferences from "../../lib/last-used-preferences"
import { REPOSITORY_LAYOUT_VERSION } from "../../lib/repository-layout"
import * as sync from "../commit-graph/use-repository-sync"
import { getWorktreeStatusCache } from "../commit-graph/worktree-status-cache"
import * as rows from "../diff/diff-file-row"
import { PhoneTabStrip } from "./phone-tab-strip"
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
  let projectLayout: () => Response | Promise<Response> = () =>
    Response.json({ path: home, layout: storedLayout })
  let savedLayout: unknown
  let saves = 0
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
    MouseEvent: window.MouseEvent,
    MutationObserver: window.MutationObserver,
    TouchEvent: window.TouchEvent,
    Node: window.Node,
    ResizeObserver: window.ResizeObserver,
    SVGElement: window.SVGElement,
    ShadowRoot: window.ShadowRoot,
    // Commands the restore does not wait on never answer, so the panels stay loading.
    fetch: (url: string, init?: RequestInit) =>
      url === "/api/project_layout" ? Promise.resolve(projectLayout())
      : url === "/api/resolve_revision" ? Promise.resolve(Response.json(null))
      : url === "/api/save_project_layout" ?
        Promise.resolve().then(() => {
          saves++
          savedLayout = JSON.parse(String(init?.body)).layout
          return Response.json(null)
        })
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
  afterEach(() => {
    jest.useRealTimers()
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
    checkTabs?: (
      container: HTMLElement,
      flush: () => Promise<void>,
    ) => Promise<void>,
    { strict = false } = {},
  ) {
    const Mode = strict ? StrictMode : Fragment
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
    let flush = async () => {}

    await act(async () => {
      root.render(
        <Mode>
          <QueryClientProvider client={new QueryClient()}>
            <RepositoryView
              onCloseRepository={() => undefined}
              onOpenedRepositoryShown={() => {
                shown = true
              }}
              openedRepository={{ project: "app", worktree }}
              project="app"
              registerLayoutFlush={(save) => {
                flush = save
                return () => undefined
              }}
            />
          </QueryClientProvider>
        </Mode>,
      )
    })
    for (let attempt = 0; attempt < 500 && !shown; attempt++) {
      await act(async () => Bun.sleep(10))
    }
    observer.disconnect()
    const shownTabLabels = tabLabels()

    try {
      await checkTabs?.(container, flush)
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

  test.each([
    ["timer", false],
    ["watch", false],
    ["timer", true],
    ["watch", true],
  ] as const)(
    "hidden tabs follow branch switches with a %s (diff open %j)",
    async (mode, withDiff) => {
      const path = "/code/hidden"
      const stored = structuredClone(storedLayout)
      const { views } = stored.layout.grid.root.data[0].data
      views.push("tree")
      Object.assign(stored.layout.panels, {
        tree: {
          id: "tree",
          contentComponent: "working-tree",
          tabComponent: "working-tree",
          params: { name: "app", path },
          title: "saved",
        },
      })
      if (withDiff) {
        views.push("diff")
        Object.assign(stored.layout.panels, {
          diff: {
            id: "diff",
            contentComponent: "diff",
            tabComponent: "diff",
            params: { name: "app", path, baseRef: "HEAD~1", headRef: "HEAD" },
            title: "HEAD~1..HEAD",
          },
        })
      }
      projectLayout = () => Response.json({ path: home, layout: stored })
      const requests: string[] = []
      let branch = "main"
      mockIPC(() => {}, { shouldMockEvents: true })
      const mocks = [
        spyOn(sync, "useWatchedProject").mockReturnValue(
          mode === "watch" ? "app" : null,
        ),
        spyOn(preferences, "useLastUsedPreferences").mockReturnValue([
          { diff: {}, graph: {}, workingTree: {} },
          () => {},
        ]),
        spyOn(theme, "useTheme").mockReturnValue("light"),
        spyOn(rows, "DiffWorkerPool").mockReturnValue(<></>),
        spyOn(window.document, "hasFocus").mockReturnValue(true),
      ]
      const timers = spyOn(window, "setTimeout")
      globalThis.fetch = (async (url: string, init?: RequestInit) => {
        const args = JSON.parse(String(init?.body))
        if (
          url === "/api/resolve_revision" ||
          (args.repoPath ?? args.path) !== path
        )
          return replaced.fetch(url, init)
        requests.push(url)
        if (url === "/api/repository_state")
          return Response.json({ currentBranch: branch, remotes: [] })
        if (url === "/api/project_snapshot")
          return Response.json({ worktrees: [{ path, branch }] })
        if (url === "/api/working_tree_fingerprint")
          return Response.json("fingerprint")
        return replaced.fetch(url, init)
      }) as typeof fetch
      try {
        await getWorktreeStatusCache(path).refresh("repository", true)
        requests.length = 0
        await openWorktree(async (container) => {
          const tab = container.querySelector('.dv-tab[aria-label="main"]')!
          const hint = container.querySelector(
            '.dv-tab[aria-label="HEAD~1..HEAD"] [title]',
          )
          expect(tab.textContent).toBe("main")
          if (withDiff) expect(hint?.textContent).toBe("main")
          const initial = requests.splice(0)
          branch = "topic"
          for (const [tick, delay] of timers.mock.calls.slice()) {
            if (delay === 2_000) await act(() => tick())
          }
          if (mode === "watch") {
            expect(requests).toEqual([])
            await act(() =>
              emit("repository-changed", {
                projectId: "app",
                isShared: true,
                worktreePaths: [path],
              }),
            )
          }
          expect(tab.textContent).toBe("topic")
          if (withDiff) expect(hint?.textContent).toBe("topic")
          else expect(initial).toEqual(["/api/project_snapshot"])
          expect(requests).toEqual(["/api/project_snapshot"])
          requests.length = 0
          await act(() => {
            tab.dispatchEvent(new MouseEvent("pointerdown"))
          })
          expect(requests).toEqual([
            "/api/working_tree_fingerprint",
            "/api/working_tree",
          ])
        })
      } finally {
        globalThis.fetch = replaced.fetch as typeof fetch
        timers.mockRestore()
        for (const mock of mocks) mock.mockRestore()
        clearMocks()
      }
    },
  )

  test("restores the saved tabs under StrictMode", async () => {
    projectLayout = () => Response.json({ path: home, layout: storedLayout })

    expect(
      (await openWorktree(undefined, { strict: true })).shownTabLabels,
    ).toEqual(["Graph", "Graph"])
  })

  test("restores and saves once when hidden and shown before the saved layout loads", async () => {
    let loadSavedLayout = () => {}
    const savedLayoutLoaded = new Promise<void>((resolve) => {
      loadSavedLayout = resolve
    })
    projectLayout = () =>
      savedLayoutLoaded.then(() =>
        Response.json({ path: home, layout: storedLayout }),
      )
    saves = 0
    const container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)
    const client = new QueryClient()
    let shown = false
    const view = (
      <RepositoryView
        onCloseRepository={() => undefined}
        onOpenedRepositoryShown={() => {
          shown = true
        }}
        openedRepository={{ project: "app", worktree }}
        project="app"
        registerLayoutFlush={() => () => undefined}
      />
    )
    const render = (mode: "hidden" | "visible") =>
      act(async () =>
        root.render(
          <StrictMode>
            <QueryClientProvider client={client}>
              <Activity mode={mode}>{view}</Activity>
            </QueryClientProvider>
          </StrictMode>,
        ),
      )

    // Fake timers also stop Bun.sleep, so waits yield through setImmediate.
    const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
    jest.useFakeTimers()
    try {
      await render("visible")
      await render("hidden")
      await render("visible")
      expect(saves).toBe(0)

      await act(async () => loadSavedLayout())
      for (let attempt = 0; attempt < 500 && !shown; attempt++) {
        await act(settle)
      }
      expect(saves).toBe(0)
      await act(async () => {
        jest.advanceTimersByTime(400)
        await settle()
      })
      expect(
        Array.from(container.querySelectorAll(".dv-tab"), (tab) =>
          tab.textContent.trim(),
        ),
      ).toEqual(["Graph", "Graph"])
      expect(saves).toBe(1)
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })

  test("keeps a floating tab in the layout saved on unmount", async () => {
    const { graph } = storedLayout.layout.panels
    projectLayout = () =>
      Response.json({
        path: home,
        layout: {
          ...storedLayout,
          layout: {
            ...storedLayout.layout,
            floatingGroups: [
              {
                position: { left: 10, top: 20, width: 300, height: 200 },
                data: { id: "2", views: ["floating"], activeView: "floating" },
              },
            ],
            panels: { graph, floating: { ...graph, id: "floating" } },
          },
        },
      })
    savedLayout = undefined

    await openWorktree(async (container) => {
      const floating = container.querySelector<HTMLElement>(
        ".dv-resize-container",
      )!
      floating.style.left = "140px"
      floating.style.top = "90px"
    })

    expect(savedLayout).toMatchObject({
      layout: {
        floatingGroups: [
          {
            position: { left: 140, top: 90 },
            data: { views: expect.arrayContaining(["floating"]) },
          },
        ],
      },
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

  async function onPhone(
    checkTabs: NonNullable<Parameters<typeof openWorktree>[0]>,
  ) {
    projectLayout = () => Response.json({ path: home, layout: storedLayout })
    window.happyDOM.setViewport({ width: 390 })
    window.happyDOM.settings.navigator.maxTouchPoints = 1
    try {
      await openWorktree(checkTabs)
    } finally {
      window.happyDOM.settings.navigator.maxTouchPoints = 0
      window.happyDOM.setViewport({ width: 1024 })
    }
  }

  function touch(target: HTMLElement, type: string, x: number) {
    const point = new window.Touch({
      identifier: 1,
      target: target as unknown as InstanceType<typeof window.EventTarget>,
      clientX: x,
      clientY: 14,
    })
    return act(async () => {
      target.dispatchEvent(
        new window.TouchEvent(type, {
          bubbles: true,
          cancelable: true,
          touches: type === "touchend" || type === "touchcancel" ? [] : [point],
          changedTouches: [point],
        }) as unknown as Event,
      )
    })
  }

  test("a phone tab stays inactive during a swipe and activates on tap", async () => {
    await onPhone(async (container) => {
      const tab = container.querySelector<HTMLElement>(
        '.phone-tab-strip [role="tab"][aria-selected="false"]',
      )!
      const label = tab.querySelector<HTMLElement>(".dv-default-tab-content")!

      await touch(label, "touchstart", 25)
      await touch(label, "touchmove", 45)
      await touch(label, "touchcancel", 45)
      expect(tab.getAttribute("aria-selected")).toBe("false")

      await touch(label, "touchstart", 25)
      await touch(label, "touchend", 25)
      expect(tab.getAttribute("aria-selected")).toBe("false")
      await act(() => label.click())
      expect(tab.getAttribute("aria-selected")).toBe("true")

      await act(() =>
        tab
          .querySelector<HTMLButtonElement>('button[aria-label="Close tab"]')!
          .click(),
      )
      expect(
        container.querySelectorAll('.phone-tab-strip [role="tab"]'),
      ).toHaveLength(1)
    })
  })

  test("dropping a held phone tab reorders the saved layout and keeps the active tab", async () => {
    savedLayout = undefined
    await onPhone(async (container, flush) => {
      const tabs = () =>
        Array.from(
          container.querySelectorAll<HTMLElement>(
            '.phone-tab-strip [role="tab"]',
          ),
        )
      const [first, second] = tabs()
      for (const [index, tab] of tabs().entries()) {
        tab.getBoundingClientRect = () =>
          new window.DOMRect(index * 100, 0, 100, 28) as unknown as DOMRect
      }
      const label = first.querySelector<HTMLElement>(".dv-default-tab-content")!
      await touch(label, "touchstart", 50)
      await act(() => Bun.sleep(270))
      const preview = container.querySelector(
        '.phone-tab-strip .dv-tab[aria-hidden="true"]',
      )
      expect(preview?.textContent).toBe("Graph")
      expect(preview?.querySelector("button")).toBeNull()
      expect(container.querySelector("[data-tab-dragging]")).not.toBeNull()
      await touch(label, "touchmove", 175)
      await touch(label, "touchend", 175)

      expect(tabs()[0] === second && tabs()[1] === first).toBe(true)
      expect(second.getAttribute("aria-selected")).toBe("true")
      expect(container.querySelector("[data-tab-dragging]")).toBeNull()
      await act(flush)
      expect(savedLayout).toMatchObject({
        layout: {
          grid: {
            root: {
              data: [{ data: { views: [expect.any(String), "graph"] } }],
            },
          },
        },
      })
    })
  })

  test("Radix opens the menu during a stationary touch hold", async () => {
    await onPhone(async (container) => {
      const label = container.querySelector<HTMLElement>(
        ".phone-tab-strip .dv-default-tab-content",
      )!
      const menuTrigger = label.closest('[data-slot="context-menu-trigger"]')!
      await act(() => {
        label.dispatchEvent(
          new window.PointerEvent("pointerdown", {
            bubbles: true,
            pointerType: "touch",
          }) as unknown as Event,
        )
      })
      await touch(label, "touchstart", 30)
      await act(() => Bun.sleep(270))
      expect(menuTrigger.getAttribute("data-state")).toBe("closed")
      expect(container.querySelector("[data-tab-dragging]")).not.toBeNull()
      await act(() => Bun.sleep(450))
      expect(menuTrigger.getAttribute("data-state")).toBe("open")
      await touch(label, "touchend", 30)
    })
  })

  test("the phone tablist moves keyboard focus and selection, and closes a tab", async () => {
    await onPhone(async (container) => {
      const [first, second] = container.querySelectorAll<HTMLElement>(
        '.phone-tab-strip [role="tab"]',
      )
      const press = (tab: HTMLElement, key: string) =>
        act(() => {
          tab.dispatchEvent(
            new window.KeyboardEvent("keydown", {
              bubbles: true,
              cancelable: true,
              key,
            }) as unknown as Event,
          )
        })
      const expectFocused = (tab: HTMLElement) => {
        expect(document.activeElement === tab).toBe(true)
        expect(tab.getAttribute("aria-selected")).toBe("true")
        const tabbable = container.querySelectorAll(
          '.phone-tab-strip [role="tab"][tabindex="0"]',
        )
        expect(tabbable.length === 1 && tabbable[0] === tab).toBe(true)
      }

      expect(first.tabIndex).toBe(-1)
      expect(second.tabIndex).toBe(0)
      second.focus()
      await press(second, "ArrowLeft")
      expectFocused(first)
      await press(first, "ArrowRight")
      expectFocused(second)
      await press(second, "Home")
      expectFocused(first)
      await press(first, "End")
      expectFocused(second)
      await press(second, "Delete")
      expectFocused(first)
      expect(second.isConnected).toBe(false)
    })
  })
  test("touching a portaled tab menu item does not start a drag", async () => {
    const container = document.createElement("div")
    const item = document.createElement("div")
    document.body.append(container, item)
    const root = createRoot(container)
    const panel = { id: "graph" }
    const subscribe = () => ({ dispose: () => undefined })
    const api = {
      activeGroup: { panels: [panel] },
      activePanel: panel,
      onDidActivePanelChange: subscribe,
      onDidLayoutChange: subscribe,
    } as unknown as DockviewApi
    try {
      await act(() =>
        root.render(
          <PhoneTabStrip
            api={api}
            prefix={null}
            renderActions={() => null}
            renderPreview={() => null}
            renderTab={() =>
              createPortal(<div role="menuitem">Close</div>, item)
            }
          />,
        ),
      )
      const close = item.querySelector<HTMLElement>('[role="menuitem"]')!
      await touch(close, "touchstart", 30)
      await act(() => Bun.sleep(270))
      expect(container.querySelector("[data-tab-dragging]")).toBeNull()
      await touch(close, "touchend", 30)
    } finally {
      await act(() => root.unmount())
      item.remove()
      container.remove()
    }
  })
})
