import { afterEach, describe, expect, mock, test } from "bun:test"

import { invoke, onUnauthorized } from "./ipc"

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe("invoke", () => {
  test("starts a keepalive HTTP request before returning", async () => {
    const requests: [string | URL | Request, RequestInit | undefined][] = []
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      requests.push([input, init])
      return Promise.resolve(
        new Response("null", {
          headers: { "Content-Type": "application/json" },
        }),
      )
    }) as typeof fetch

    const saving = invoke(
      "save_project_layout",
      { project: "/repo/.git" },
      { keepalive: true },
    )

    expect(requests).toHaveLength(1)
    expect(requests[0][0]).toBe("/api/save_project_layout")
    expect(requests[0][1]?.keepalive).toBe(true)
    await saving
  })

  test("tells listeners when the sharing cookie is rejected", async () => {
    const unauthorized = mock()
    const stopListening = onUnauthorized(unauthorized)
    let status = 500
    globalThis.fetch = Object.assign(
      () => Promise.resolve(new Response("Request failed", { status })),
      { preconnect: originalFetch.preconnect },
    )

    try {
      await expect(invoke("repository_fingerprint")).rejects.toThrow(
        "Request failed",
      )
      expect(unauthorized).not.toHaveBeenCalled()

      status = 401
      await expect(invoke("repository_fingerprint")).rejects.toThrow(
        "Request failed",
      )
      expect(unauthorized).toHaveBeenCalledTimes(1)

      stopListening()
      await expect(invoke("repository_fingerprint")).rejects.toThrow(
        "Request failed",
      )
      expect(unauthorized).toHaveBeenCalledTimes(1)
    } finally {
      stopListening()
    }
  })
})
