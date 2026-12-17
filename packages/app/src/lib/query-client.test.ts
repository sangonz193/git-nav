import { MutationObserver, onlineManager } from "@tanstack/react-query"
import { expect, test } from "bun:test"

import { createQueryClient } from "./query-client"

test("rejects browser mutations while offline", async () => {
  const wasOnline = onlineManager.isOnline()
  onlineManager.setOnline(false)

  try {
    const error = new Error("Server unreachable")
    const mutation = new MutationObserver(createQueryClient(), {
      mutationFn: () => Promise.reject(error),
    })
    const rejection = mutation
      .mutate(undefined)
      .catch((reason: unknown) => reason)

    expect(mutation.getCurrentResult().isPaused).toBe(false)
    expect(await rejection).toBe(error)
  } finally {
    onlineManager.setOnline(wasOnline)
  }
})

test("keeps browser queries in online mode", () => {
  expect(createQueryClient().getDefaultOptions().queries?.networkMode).toBe(
    "online",
  )
})
