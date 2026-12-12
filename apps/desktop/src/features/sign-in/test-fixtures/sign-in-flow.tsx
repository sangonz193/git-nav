import assert from "node:assert/strict"
import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query"
import { Window } from "happy-dom"
import { act, useEffect } from "react"

const url = "http://localhost/?repository=%2Fcode%2Fapp"
const window = new Window({ url })
Object.assign(globalThis, {
  window,
  document: window.document,
  IS_REACT_ACT_ENVIRONMENT: true,
})
const DomEvent = window.Event as unknown as typeof Event
let signedIn = false
let heldSession: Promise<void> | undefined
const pairedCodes: string[] = []
globalThis.fetch = Object.assign(
  async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (input === "/api/session") {
      const session = { authenticated: signedIn, pairing: true }
      await heldSession
      return Response.json(session)
    }
    if (input === "/api/pair") {
      assert.equal(
        new Headers(init?.headers).get("Content-Type"),
        "application/json",
      )
      const { code } = JSON.parse(String(init?.body)) as { code: string }
      pairedCodes.push(code)
      if (code !== "ABC234") return new Response(null, { status: 401 })
      signedIn = true
      return new Response(null, { status: 204 })
    }
    assert.equal(input, "/api/repository_fingerprint")
    return signedIn ?
        Response.json("fingerprint")
      : new Response("Add ?token=… to the URL to open Git Nav.", {
          status: 401,
        })
  },
  { preconnect: globalThis.fetch.preconnect },
)
// React DOM checks for input event support when it loads, so it must load after the DOM exists.
const { createRoot } = await import("react-dom/client")
const { invoke } = await import("@/lib/ipc")
const { SessionGate } = await import("../sign-in")
const { WRONG_CODE } = await import("../session")
notifyManager.setScheduler(queueMicrotask)
notifyManager.setNotifyFunction((callback) => {
  act(callback)
})

let mounts = 0
export function SignedInApp() {
  useEffect(() => {
    mounts++
  }, [])
  const fingerprint = useQuery({
    queryKey: ["fingerprint"],
    queryFn: () => invoke("repository_fingerprint", { repoPath: "/repo" }),
  })
  return <p>{fingerprint.data ?? "loading"}</p>
}

const client = new QueryClient({
  defaultOptions: { queries: { retry: false } },
})
const container = document.createElement("div")
document.body.append(container)
const root = createRoot(container)
await act(async () => {
  root.render(
    <QueryClientProvider client={client}>
      <SessionGate>
        <SignedInApp />
      </SessionGate>
    </QueryClientProvider>,
  )
})
async function waitFor(assertion: () => void) {
  const deadline = performance.now() + 2_000
  while (true) {
    try {
      assertion()
      return
    } catch (error) {
      if (
        !(error instanceof assert.AssertionError) ||
        performance.now() >= deadline
      ) {
        throw error
      }
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
  }
}
function codeInput() {
  const input = container.querySelector<HTMLInputElement>(
    'input[autocomplete="one-time-code"]',
  )
  assert.ok(input)
  return input
}
async function signIn(code: string) {
  const input = codeInput()
  const setValue = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value",
  )?.set
  await act(async () => {
    setValue?.call(input, code)
    input.dispatchEvent(new DomEvent("input", { bubbles: true }))
  })
  assert.equal(codeInput().value, code.toUpperCase())
  await act(async () => {
    container
      .querySelector("form")
      ?.dispatchEvent(
        new DomEvent("submit", { bubbles: true, cancelable: true }),
      )
  })
}

await waitFor(() => codeInput())
assert.equal(mounts, 0)

await signIn("wrong1")
await waitFor(() => {
  assert.equal(
    container.querySelector('[role="alert"]')?.textContent,
    WRONG_CODE,
  )
})

await signIn("abc234")
await waitFor(() => assert.equal(container.textContent, "fingerprint"))
assert.deepEqual(pairedCodes, ["WRONG1", "ABC234"])
assert.equal(mounts, 1)
assert.equal(window.location.href, url)

signedIn = false
await act(async () => {
  await client.invalidateQueries({ queryKey: ["fingerprint"] })
})
await waitFor(() => codeInput())
assert.equal(client.getQueryState(["fingerprint"])?.status, "error")

await signIn("abc234")
await waitFor(() => assert.equal(container.textContent, "fingerprint"))
assert.equal(mounts, 2)
assert.equal(client.getQueryState(["fingerprint"])?.errorUpdateCount, 0)
assert.equal(window.location.href, url)

signedIn = false
await act(async () => {
  await client.invalidateQueries({ queryKey: ["fingerprint"] })
})
await waitFor(() => codeInput())
let releaseSession = () => {}
heldSession = new Promise((resolve) => (releaseSession = resolve))
await act(async () => {
  void client.refetchQueries({ queryKey: ["session"] })
})
await signIn("abc234")
await waitFor(() => assert.equal(container.textContent, "fingerprint"))
heldSession = undefined
await act(async () => {
  releaseSession()
  await new Promise((resolve) => setTimeout(resolve, 20))
})
assert.equal(container.textContent, "fingerprint")

await act(async () => root.unmount())
client.clear()
await window.happyDOM.close()
