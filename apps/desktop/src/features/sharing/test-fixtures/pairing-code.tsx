import assert from "node:assert/strict"
import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query"
import { emit } from "@tauri-apps/api/event"
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks"
import { Window } from "happy-dom"
import { act, useLayoutEffect } from "react"
import { createRoot } from "react-dom/client"

const window = new Window()
Object.assign(globalThis, {
  window,
  document: window.document,
  IS_REACT_ACT_ENVIRONMENT: true,
})
const errors: (string | null)[] = []
let nextCreation = {
  code: "",
  announcedBeforeResponse: [] as (string | null)[],
}

mockWindows("main")
mockIPC(
  async (command) => {
    if (command !== "create_pairing_code") {
      throw new Error(`Unexpected command: ${command}`)
    }
    const { code, announcedBeforeResponse } = nextCreation
    for (const announced of announcedBeforeResponse) {
      await emit("pairing-code-changed", announced)
    }
    return { code, expiresInSeconds: 300 }
  },
  { shouldMockEvents: true },
)

const { usePairingCode } = await import("../pairing-code")
notifyManager.setScheduler(queueMicrotask)
notifyManager.setNotifyFunction((callback) => {
  act(callback)
})
let pairing: ReturnType<typeof usePairingCode> | undefined
export function Harness() {
  const value = usePairingCode((error) => errors.push(error))
  useLayoutEffect(() => {
    pairing = value
  })
  return null
}
const displayedCode = () => pairing?.data?.code
const client = new QueryClient()
const root = createRoot(document.createElement("div"))
await act(async () => {
  root.render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  )
})

const announce = (code: string | null) =>
  act(async () => emit("pairing-code-changed", code))

async function createCode(
  code: string,
  announcedBeforeResponse: (string | null)[],
) {
  nextCreation = { code, announcedBeforeResponse }
  await act(async () => {
    await pairing!.mutateAsync()
  })
}

await createCode("AAAAAA", ["AAAAAA"])
assert.equal(displayedCode(), "AAAAAA")

await announce("AAAAAA")
assert.equal(displayedCode(), "AAAAAA")

await announce("CCCCCC")
assert.equal(displayedCode(), undefined)

await createCode("BBBBBB", ["BBBBBB"])
assert.equal(displayedCode(), "BBBBBB")
await createCode("DDDDDD", ["DDDDDD"])
assert.equal(displayedCode(), "DDDDDD")

await createCode("EEEEEE", [])
assert.equal(displayedCode(), "EEEEEE")

await announce("EEEEEE")
assert.equal(displayedCode(), "EEEEEE")

await announce(null)
assert.equal(displayedCode(), undefined)

await createCode("FFFFFF", ["FFFFFF", null])
assert.equal(displayedCode(), undefined)
assert.deepEqual(errors, [null, null, null, null, null])

await act(async () => root.unmount())
client.clear()
await window.happyDOM.close()
