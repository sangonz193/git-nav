import type { Project } from "@workspace/ipc/generated/Project"
import assert from "node:assert/strict"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Window } from "happy-dom"
import { act } from "react"

import { TooltipProvider } from "@workspace/shadcn/components/tooltip"

const window = new Window({ url: "http://localhost" })
Object.assign(globalThis, {
  window,
  document: window.document,
  ResizeObserver: window.ResizeObserver,
  Event: window.Event,
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  IS_REACT_ACT_ENVIRONMENT: true,
})
// React DOM checks for input event support when it loads, so it has to load after the DOM exists.
const { createRoot } = await import("react-dom/client")
const { RepositorySidebar } = await import("../repository-sidebar")

function project(name: string) {
  return {
    id: `/code/${name}/.git`,
    name,
    path: `/code/${name}`,
    worktrees: [],
  }
}
const projects = [project("app"), project("other")]
const selected: Project[] = []

const container = window.document.createElement("div")
window.document.body.append(container)
const root = createRoot(container as unknown as HTMLElement)
await act(async () => {
  root.render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <RepositorySidebar
          active={null}
          onCollapse={() => {}}
          onOpenInNewWindow={() => {}}
          onRemove={() => {}}
          onSelect={(target) => selected.push(target)}
          projects={projects}
          projectsError={null}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  )
})

const input = container.querySelector("input")!
const setValue = Object.getOwnPropertyDescriptor(
  window.HTMLInputElement.prototype,
  "value",
)!.set!

function listed() {
  return [...container.querySelectorAll("[cmdk-item]")].map((item) =>
    item.getAttribute("title"),
  )
}
function highlighted() {
  return container
    .querySelector('[cmdk-item][data-selected="true"]')
    ?.getAttribute("title")
}
async function type(text: string) {
  await act(async () => {
    setValue.call(input, text)
    input.dispatchEvent(new window.Event("input", { bubbles: true }))
  })
}
async function press(
  key: string,
  options?: ConstructorParameters<typeof window.KeyboardEvent>[1],
  target: Pick<typeof input, "dispatchEvent"> = input,
) {
  const event = new window.KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key,
    ...options,
  })
  await act(async () => {
    target.dispatchEvent(event)
  })
  return event
}

assert.equal(highlighted(), "/code/app")
await press("ArrowDown")
assert.equal(highlighted(), "/code/other")
assert.equal(input.getAttribute("role"), "combobox")
const highlightedItem = container.querySelector(
  '[cmdk-item][data-selected="true"]',
)!
assert.equal(input.getAttribute("aria-activedescendant"), highlightedItem.id)
await press("Enter")
assert.deepEqual(selected, [projects[1]])
selected.length = 0
await press("ArrowUp")
assert.equal(highlighted(), "/code/app")
await act(async () =>
  container
    .querySelector('[cmdk-item][title="/code/other"]')!
    .dispatchEvent(new window.PointerEvent("pointermove", { bubbles: true })),
)
assert.equal(highlighted(), "/code/app")

const options = container.querySelector('[aria-label="other options"]')!
await press("Enter", {}, options)
await press("ArrowDown", {}, options)
await act(async () =>
  options.dispatchEvent(new window.MouseEvent("click", { bubbles: true })),
)
assert.deepEqual(selected, [])
assert.equal(highlighted(), "/code/app")

await type("OTH")
assert.deepEqual(listed(), ["/code/other"])
assert.equal(highlighted(), "/code/other")

await type("zzz")
assert.deepEqual(listed(), [])
assert.match(container.textContent ?? "", /No matching projects/)

await type("ap")
await press("Enter", { isComposing: true })
await press("Escape", { keyCode: 229 })
assert.deepEqual(selected, [])
assert.equal(input.value, "ap")
await press("Enter")
assert.deepEqual(selected, [projects[0]])
assert.equal(input.value, "")
assert.equal(listed().length, 2)

await type("app")
assert.equal((await press("Escape")).defaultPrevented, true)
assert.equal(input.value, "")
assert.equal(listed().length, 2)
assert.equal((await press("Escape")).defaultPrevented, false)

const list = container.querySelector("[cmdk-list]")!
assert.equal(list.getAttribute("aria-label"), "Projects")
function highlightShown() {
  const item = container.querySelector('[cmdk-item][data-selected="true"]')!
  return item.classList.contains("data-selected:bg-sidebar-accent/60")
}
await act(async () => input.blur())
assert.equal(highlightShown(), false)
await act(async () => (list as typeof input).focus())
assert.equal(highlightShown(), true)
selected.length = 0
await press("ArrowDown", {}, list)
assert.equal(highlighted(), "/code/other")
await press("Enter", {}, list)
assert.deepEqual(selected, [projects[1]])

await act(async () => root.unmount())
await window.happyDOM.close()
