import assert from "node:assert/strict"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks"
import { Window } from "happy-dom"
import { act } from "react"

const window = new Window({
  url: "http://localhost",
  width: 1280,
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
window.localStorage.setItem("git-nav.workspace.sidebar-collapsed", "true")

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
function filter() {
  return window.document.querySelector<
    InstanceType<typeof window.HTMLInputElement>
  >('input[aria-label="Filter projects"]')
}
for (let attempt = 0; attempt < 40 && !filter(); attempt++) {
  await act(async () => Bun.sleep(5))
}

const sidebar = filter()!.closest("nav")!.parentElement!.parentElement!
assert.ok(sidebar instanceof window.HTMLElement)
assert.equal(sidebar.style.visibility, "hidden")

async function shortcut() {
  const event = new window.KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key: "p",
    metaKey: true,
  })
  await act(async () => window.dispatchEvent(event))
  return event.defaultPrevented
}

assert.equal(await shortcut(), true)
assert.equal(sidebar.style.visibility, "")
assert.equal(window.document.activeElement, filter())

const setValue = Object.getOwnPropertyDescriptor(
  window.HTMLInputElement.prototype,
  "value",
)!.set!
await act(async () => {
  setValue.call(filter(), "app")
  filter()!.dispatchEvent(new window.Event("input", { bubbles: true }))
})
assert.equal(await shortcut(), true)
assert.equal(filter()!.selectionStart, 0)
assert.equal(filter()!.selectionEnd, 3)
await act(async () => {
  setValue.call(filter(), "")
  filter()!.dispatchEvent(new window.Event("input", { bubbles: true }))
})

await act(async () => window.happyDOM.setViewport({ width: 600 }))
assert.equal(filter(), null)
assert.equal(await shortcut(), true)

const input = filter()!
const sheet = input.closest('[data-slot="sheet-content"]')!
assert.ok(sheet.classList.contains("bg-sidebar"))
assert.ok(sheet.classList.contains("data-[side=left]:w-full"))
assert.ok(sheet.classList.contains("pt-(--titlebar-height)"))
const hideButton = sheet.querySelector<
  InstanceType<typeof window.HTMLButtonElement>
>('button[aria-label="Hide sidebar"]')!
assert.equal(sheet.getAttribute("data-state"), "open")
assert.equal(document.activeElement, input)

for (const role of ["dialog", "alertdialog", "menu"]) {
  const overlay = document.createElement("div")
  overlay.setAttribute("role", role)
  overlay.dataset.state = "open"
  document.body.append(overlay)
  assert.equal(await shortcut(), false, role)
  overlay.remove()
}

await act(async () => hideButton.focus())
assert.equal(await shortcut(), true)
assert.equal(document.activeElement, input)

const closeAnimation = document.createElement("style")
closeAnimation.textContent =
  '[data-slot="sheet-content"][data-state="closed"] { animation-name: close; }'
document.head.append(closeAnimation)
await act(async () => hideButton.click())
assert.equal(sheet.getAttribute("data-state"), "closed")
assert.equal(filter(), input)
await act(async () => hideButton.focus())
assert.equal(await shortcut(), true)
assert.equal(sheet.getAttribute("data-state"), "open")
assert.equal(document.activeElement, input)

closeAnimation.remove()
await act(async () => hideButton.click())
assert.equal(filter(), null)

await act(async () => root.unmount())
await window.happyDOM.close()
