import { expect, spyOn, test } from "bun:test"
import {
  getOrCreateWorkerPoolSingleton,
  terminateWorkerPoolSingleton,
} from "@pierre/diffs/worker"
import { TooltipProvider } from "@workspace/shadcn/components/tooltip"
import type { DockviewApi, DockviewPanelApi } from "dockview-react"
import { Window } from "happy-dom"
import { act } from "react"
import { createRoot } from "react-dom/client"

import { ThemeProvider } from "@/components/theme-provider"
import * as preferences from "@/lib/last-used-preferences"
import type { LastUsedPreferences } from "@/lib/last-used-preferences"
import { WorkingTreePanel } from "../working-tree/working-tree-panel"
import { DiffPanel } from "./diff-panel"

const headRef = "refs/heads/pwa-dark-splash"

async function withPanel(
  panel: "diff" | "working tree",
  run: (fixture: {
    container: HTMLElement
    compare: () => Response
    refresh: (response: Response) => Promise<void>
  }) => Promise<void>,
  diffPreferences: LastUsedPreferences["diff"] = {},
) {
  const window = new Window({ url: "http://localhost" })
  Object.defineProperties(window.HTMLElement.prototype, {
    offsetHeight: { get: () => 400 },
    offsetWidth: { get: () => 900 },
  })
  const file = {
    oldOid: null,
    newOid: null,
    oldPath: "splash.css",
    newPath: "splash.css",
    status: "modified",
    additions: 1,
    deletions: 1,
    isBinary: false,
    splitRows: 1,
    unifiedRows: 2,
    hunkRows: 1,
  }
  const compare = () =>
    Response.json({ baseSha: "base", headSha: "head", files: [file] })
  let comparison = compare()
  const globals = {
    window,
    document: window.document,
    navigator: window.navigator,
    CustomEvent: window.CustomEvent,
    Document: window.Document,
    DOMRect: window.DOMRect,
    Node: window.Node,
    HTMLElement: window.HTMLElement,
    getComputedStyle: window.getComputedStyle.bind(window),
    ResizeObserver: window.ResizeObserver,
    IntersectionObserver: window.IntersectionObserver,
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async (url: string) => {
      switch (url) {
        case "/api/compare_refs":
          return comparison
        case "/api/repository_fingerprint":
        case "/api/working_tree_fingerprint":
          return Response.json("fingerprint")
        case "/api/working_tree":
          return Response.json({
            branch: null,
            headSha: null,
            headMessage: null,
            indexFingerprint: "index",
            pendingOperation: null,
            conflicted: [],
            staged: [],
            unstaged: [],
          })
        case "/api/viewed_files":
          return Response.json([])
        default:
          return new Response(null, { status: 404 })
      }
    },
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
  const container = document.body.appendChild(document.createElement("div"))
  const root = createRoot(container)
  const api = {
    isVisible: true,
    onDidVisibilityChange: () => ({ dispose() {} }),
    updateParameters() {},
  } as unknown as DockviewPanelApi
  const refresh = async (response: Response) => {
    comparison = response
    await act(() => {
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Refresh the comparison"]',
        )!
        .click()
    })
  }
  const preferencesMock = spyOn(
    preferences,
    "useLastUsedPreferences",
  ).mockReturnValue([
    { diff: diffPreferences, graph: {}, workingTree: {} },
    () => {},
  ])
  try {
    getOrCreateWorkerPoolSingleton({
      poolOptions: {
        poolSize: 1,
        workerFactory: () =>
          new Worker(
            import.meta.resolve("@pierre/diffs/worker/worker-portable.js"),
          ),
      },
      highlighterOptions: {},
    })
    const containerApi = {} as DockviewApi
    await act(() => {
      root.render(
        <ThemeProvider>
          <TooltipProvider>
            {panel === "diff" ?
              <DiffPanel
                api={api}
                containerApi={containerApi}
                params={{
                  name: "app",
                  path: "/app",
                  baseRef: "origin/main",
                  headRef,
                }}
              />
            : <WorkingTreePanel
                api={api}
                containerApi={containerApi}
                params={{ name: "app", path: "/app" }}
              />
            }
          </TooltipProvider>
        </ThemeProvider>,
      )
    })
    await run({ container, compare, refresh })
  } finally {
    try {
      await act(() => root.unmount())
    } finally {
      terminateWorkerPoolSingleton()
      preferencesMock.mockRestore()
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
}

test("clears files only when a comparison ref is missing and can load again", async () => {
  await withPanel("diff", async ({ container, compare, refresh }) => {
    const sidebar = () => container.querySelector(".diff-file-list")
    const card = () => container.querySelector(".diff-file-slot")
    expect(sidebar()?.textContent).toContain("splash.css")
    expect(card()?.textContent).toContain("splash.css")

    await refresh(new Response("Could not find a merge base.", { status: 500 }))
    expect(container.textContent).toContain("Could not find a merge base.")
    expect(sidebar()?.textContent).toContain("splash.css")
    expect(card()?.textContent).toContain("splash.css")

    await refresh(Response.json({ missingRef: headRef }))
    expect(container.querySelector(".diff-empty")?.textContent).toBe(
      "pwa-dark-splash no longer exists",
    )
    expect(sidebar()).toBeNull()
    expect(card()).toBeNull()
    const pickers = Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        'button[aria-haspopup="dialog"]',
      ),
    ).filter((button) => !button.disabled)
    expect(pickers.map((button) => button.textContent)).toEqual(
      expect.arrayContaining(["origin/main", "pwa-dark-splash"]),
    )

    await refresh(compare())
    expect(container.textContent).not.toContain("no longer exists")
    expect(sidebar()?.textContent).toContain("splash.css")
    expect(card()?.textContent).toContain("splash.css")
  })
})

test.each(["diff", "working tree"] as const)(
  "keeps focus on the changed files toggle in the %s panel",
  async (panel) => {
    await withPanel(panel, async ({ container }) => {
      const toggle = () =>
        container.querySelector<HTMLButtonElement>(
          '[aria-label="Toggle changed files"]',
        )!
      expect(toggle().getAttribute("aria-expanded")).toBe("true")
      expect(container.querySelector(".diff-drawer")).toBeNull()
      await act(() => toggle().focus())
      for (const expanded of ["false", "true"]) {
        const focused = document.activeElement as HTMLButtonElement
        expect(focused).toBe(toggle())
        await act(() => focused.click())
        expect(toggle().getAttribute("aria-expanded")).toBe(expanded)
        expect(document.activeElement).toBe(toggle())
      }
    })
  },
)

test.each([
  [{ hideViewed: true, excludedFileTypes: [".md"] }, ""],
  [{ excludedFileTypes: [".css"] }, "1"],
])(
  "counts the files the filters hide on the filter button for %o",
  async (diffPreferences, badge) => {
    await withPanel(
      "diff",
      async ({ container }) => {
        expect(
          container.querySelector('[aria-label="Filter changed files"]')
            ?.textContent,
        ).toBe(badge)
      },
      diffPreferences,
    )
  },
)
