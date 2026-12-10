import assert from "node:assert/strict"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks"
import { Window } from "happy-dom"
import { act } from "react"

const window = new Window({
  url: "http://localhost",
  width: 600,
  height: 800,
  settings: { navigator: { userAgent: "Macintosh" } },
})
Object.assign(globalThis, {
  window,
  document: window.document,
  navigator: window.navigator,
  localStorage: window.localStorage,
  sessionStorage: window.sessionStorage,
  customElements: window.customElements,
  CustomEvent: window.CustomEvent,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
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

mockWindows("main")
mockIPC(
  (command) => {
    if (command === "sidebar_projects") {
      return [
        { id: "/code/app/.git", name: "app", path: "/code/app", worktrees: [] },
      ]
    }
    if (command === "window_session") return { active: null }
    if (command === "take_opened_repositories") return []
    return null
  },
  { shouldMockEvents: true },
)

const { createRoot } = await import("react-dom/client")
const { TooltipProvider } = await import("@workspace/shadcn/components/tooltip")
const { WorkspaceWindow } = await import("../workspace-window")

const container = document.createElement("div")
document.body.append(container)
const root = createRoot(container)
await act(async () => {
  root.render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <WorkspaceWindow />
      </TooltipProvider>
    </QueryClientProvider>,
  )
})
for (
  let attempt = 0;
  attempt < 40 && !container.querySelector("main");
  attempt++
) {
  await act(async () => Bun.sleep(5))
}
assert.ok(container.querySelector("main"))

await act(async () => {
  window.dispatchEvent(
    new window.KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "b",
      metaKey: true,
    }),
  )
})

const sheet = window.document.querySelector('[role="dialog"]')!
const input = sheet.querySelector("input")!
assert.equal(sheet.getAttribute("data-state"), "open")
await act(async () => input.focus())

const setValue = Object.getOwnPropertyDescriptor(
  window.HTMLInputElement.prototype,
  "value",
)!.set!
await act(async () => {
  setValue.call(input, "app")
  input.dispatchEvent(new window.Event("input", { bubbles: true }))
})

async function escape() {
  await act(async () => {
    input.dispatchEvent(
      new window.KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Escape",
      }),
    )
  })
}

await escape()
assert.equal(input.value, "")
assert.equal(sheet.getAttribute("data-state"), "open")
assert.equal(document.activeElement, input)

await escape()
assert.equal(window.document.querySelector('[role="dialog"]'), null)

await act(async () => root.unmount())
await window.happyDOM.close()
