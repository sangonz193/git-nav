import assert from "node:assert/strict"
import { Window } from "happy-dom"
import { act } from "react"

const window = new Window()
Object.assign(globalThis, {
  window,
  document: window.document,
  CustomEvent: window.CustomEvent,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  HTMLFormElement: window.HTMLFormElement,
  HTMLInputElement: window.HTMLInputElement,
  MutationObserver: window.MutationObserver,
  Node: window.Node,
  NodeFilter: window.NodeFilter,
  ResizeObserver: window.ResizeObserver,
  getComputedStyle: window.getComputedStyle.bind(window),
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  IS_REACT_ACT_ENVIRONMENT: true,
})

const { createRoot } = await import("react-dom/client")
const { TooltipProvider } = await import("@workspace/shadcn/components/tooltip")
const { DiffFileFilter } = await import("../diff-file-filter")

const container = document.body.appendChild(document.createElement("div"))
const root = createRoot(container)
const render = (
  paths: string[],
  allFileTotals: { count: number; additions: number; deletions: number } | null,
) =>
  act(() => {
    root.render(
      <TooltipProvider>
        <DiffFileFilter
          allFileTotals={allFileTotals}
          excludedTypes={[".ts"]}
          hideUnchangedRenames={false}
          hideViewed={false}
          onExcludedTypesChange={() => {}}
          onHideUnchangedRenamesChange={() => {}}
          onHideViewedChange={() => {}}
          paths={paths}
          unchangedRenameCount={0}
          viewedCount={0}
        />
      </TooltipProvider>,
    )
  })

try {
  await render(["splash.css"], null)
  const trigger = container.querySelector<HTMLButtonElement>(
    '[aria-label="Filter changed files"]',
  )
  assert.ok(trigger)
  await act(() => trigger.click())
  const popover = document.querySelector('[data-slot="popover-content"]')
  assert.ok(popover)
  const statusText = "StatusViewed filesUnchanged renames"
  assert.equal(popover.firstElementChild?.textContent, statusText)

  await render(["splash.css", "app.ts"], {
    count: 2,
    additions: 1494,
    deletions: 753,
  })
  const summary = popover.firstElementChild
  assert.ok(summary)
  assert.ok(summary.textContent?.startsWith("All 2 changed files"))
  assert.deepEqual(
    Array.from(
      summary.querySelectorAll(".diff-file-stat > span"),
      (span) => span.textContent,
    ),
    [`+${(1494).toLocaleString()}`, `−${(753).toLocaleString()}`],
  )
  assert.equal(summary.nextElementSibling?.textContent, statusText)

  await render(["splash.css"], null)
  assert.equal(popover.firstElementChild?.textContent, statusText)
} finally {
  await act(() => root.unmount())
  await window.close()
}
