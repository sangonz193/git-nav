import assert from "node:assert/strict"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Window } from "happy-dom"
import { act, StrictMode, useLayoutEffect } from "react"
import { createRoot } from "react-dom/client"

const window = new Window({ url: "http://localhost/?repository=/code/app" })
Object.assign(globalThis, {
  window,
  document: window.document,
  sessionStorage: window.sessionStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
})
const app = { id: "/code/app/.git", path: "/code/app" }
const other = { id: "/code/other/.git", path: "/code/other" }
const opens: ((opened: unknown) => void)[] = []
let projectReads = 0
globalThis.fetch = Object.assign(
  async (input: Parameters<typeof fetch>[0]) => {
    if (input === "/api/sidebar_projects") {
      projectReads++
      return Response.json([app, other])
    }
    assert.equal(input, "/api/open_repository")
    const { promise, resolve } = Promise.withResolvers<unknown>()
    opens.push(resolve)
    return Response.json(await promise)
  },
  { preconnect: globalThis.fetch.preconnect },
)

const { useWorkspace } = await import("../use-workspace")
const layoutFlush = { current: async () => {} }
let workspace: ReturnType<typeof useWorkspace> | undefined
export function Harness() {
  const value = useWorkspace(layoutFlush)
  useLayoutEffect(() => {
    workspace = value
  })
  return null
}
const client = new QueryClient({
  defaultOptions: { queries: { retry: false } },
})
const root = createRoot(document.createElement("div"))
await act(async () => {
  root.render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>
    </StrictMode>,
  )
})
async function waitUntil(condition: () => boolean) {
  for (let attempt = 0; attempt < 40 && !condition(); attempt++) {
    await act(async () => Bun.sleep(5))
  }
  assert.ok(condition())
}

await waitUntil(() => opens.length === 2)
const [obsoleteOpen, currentOpen] = opens
await act(async () => currentOpen!({ project: app.id, worktree: null }))
await waitUntil(() => workspace?.state?.active?.project === app.id)

await act(async () => workspace!.show(other))
assert.deepEqual(workspace!.state, { active: { project: other.id } })

const readsBeforeObsoleteOpen = projectReads
await act(async () => obsoleteOpen!({ project: app.id, worktree: null }))
await waitUntil(() => projectReads > readsBeforeObsoleteOpen)
assert.deepEqual(workspace!.state, { active: { project: other.id } })

await act(async () => root.unmount())
client.clear()
await window.happyDOM.close()
