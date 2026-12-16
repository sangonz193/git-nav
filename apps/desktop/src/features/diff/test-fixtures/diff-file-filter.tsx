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
const { excludedTypesPresent, isExcludedType } =
  await import("../diff-file-types")

const container = document.body.appendChild(document.createElement("div"))
const root = createRoot(container)
const excludedChanges: string[][] = []

const render = (
  paths: string[],
  excludedTypes: string[],
  allFileTotals: {
    count: number
    additions: number
    deletions: number
  } | null = null,
) =>
  act(() => {
    root.render(
      <TooltipProvider>
        <DiffFileFilter
          allFileTotals={allFileTotals}
          excludedTypes={excludedTypes}
          filteredOutCount={
            paths.filter((path) => isExcludedType(path, new Set(excludedTypes)))
              .length
          }
          hideUnchangedRenames={false}
          hideViewed={false}
          onExcludedTypesChange={(types) => excludedChanges.push(types)}
          onHideUnchangedRenamesChange={() => {}}
          onHideViewedChange={() => {}}
          paths={paths}
          presentExcludedTypes={excludedTypesPresent(paths, excludedTypes)}
          unchangedRenameCount={0}
          viewedCount={0}
        />
      </TooltipProvider>,
    )
  })

function trigger() {
  const button = container.querySelector<HTMLButtonElement>(
    '[aria-label="Filter changed files"]',
  )
  assert.ok(button)
  return button
}

function popover() {
  const content = document.querySelector('[data-slot="popover-content"]')
  assert.ok(content)
  return content
}

function typeRows() {
  return Array.from(
    popover().querySelectorAll("code"),
    (code) => code.textContent,
  )
}

function typeCheckbox(type: string) {
  const checkbox = document.getElementById(`diff-filter-type-${type}`)
  assert.ok(checkbox)
  return checkbox
}

function showAllButton() {
  return (
    Array.from(popover().querySelectorAll("button")).find(
      (button) => button.textContent === "Show all",
    ) ?? null
  )
}

const statusText = "StatusViewed filesUnchanged renames"

try {
  render(["splash.css"], [".ts"])
  await act(() => trigger().click())
  assert.equal(popover().firstElementChild?.textContent, statusText)
  assert.deepEqual(typeRows(), [".css"])
  assert.equal(trigger().textContent, "")
  assert.equal(showAllButton(), null)

  const totals = { count: 2, additions: 1494, deletions: 753 }
  render(["splash.css", "app.ts"], [".ts"], totals)
  const summary = popover().firstElementChild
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
  assert.deepEqual(typeRows(), [".css", ".ts"])
  assert.equal(trigger().textContent, "1")
  assert.equal(typeCheckbox(".ts").getAttribute("aria-checked"), "false")

  render(["splash.css", "app.ts"], [".ts", ".md"])
  await act(() => showAllButton()?.click())
  assert.deepEqual(excludedChanges.at(-1), [".md"])

  render(["splash.css"], [".md"])
  assert.deepEqual(typeRows(), [".css"])
  assert.equal(trigger().textContent, "")
  assert.equal(showAllButton(), null)

  render(["a.test.ts"], [".e2e.test.ts"])
  assert.deepEqual(typeRows(), [".ts", ".test.ts"])
  assert.equal(typeCheckbox(".test.ts").getAttribute("aria-checked"), "true")
  await act(() => typeCheckbox(".test.ts").click())
  assert.deepEqual(excludedChanges.at(-1), [".e2e.test.ts", ".test.ts"])

  render(["a.test.ts"], [".e2e.test.ts", ".test.ts"])
  assert.equal(typeCheckbox(".test.ts").getAttribute("aria-checked"), "false")
  await act(() => typeCheckbox(".test.ts").click())
  assert.deepEqual(excludedChanges.at(-1), [".e2e.test.ts"])

  render(["splash.css"], [".ts"], null)
  assert.equal(popover().firstElementChild?.textContent, statusText)

  render(["splash.css"], [], { count: 1, additions: 1, deletions: 1 })
  assert.ok(
    popover().firstElementChild?.textContent?.startsWith("1 changed file+"),
  )
} finally {
  await act(() => root.unmount())
  await window.close()
}
