import { afterEach, describe, expect, mock, test } from "bun:test"

import { UNREACHABLE, invoke, onUnauthorized, stream } from "./ipc"

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

test("streams a browser graph window with optional paging", () => {
  const originalEventSource = globalThis.EventSource
  const events = new EventTarget()
  const close = mock()
  const open = mock()
  globalThis.EventSource = class {
    constructor(url: string) {
      open(url)
    }
    addEventListener = events.addEventListener.bind(events)
    close = close
  } as unknown as typeof EventSource

  try {
    const result = mock()
    stream(
      "stream_commit_graph",
      { repoPath: "/repo", offset: 2000, limit: undefined },
      mock(),
      mock(),
      ({ hasMore }) => result(hasMore),
    )
    expect(open).toHaveBeenCalledWith(
      "/api/stream_commit_graph?repoPath=%2Frepo&offset=2000",
    )
    events.dispatchEvent(new MessageEvent("done", { data: '{"hasMore":true}' }))
    expect(result).toHaveBeenCalledWith(true)
    expect(close).toHaveBeenCalledTimes(1)
  } finally {
    globalThis.EventSource = originalEventSource
  }
})

test("reports a browser stream the server refuses", () => {
  const originalEventSource = globalThis.EventSource
  const sources: { onerror: () => void }[] = []
  globalThis.EventSource = class {
    static CLOSED = 2
    readyState = 2
    onerror = () => {}
    constructor() {
      sources.push(this)
    }
    addEventListener = mock()
    close = mock()
  } as unknown as typeof EventSource

  try {
    const failed = mock()
    stream(
      "stream_commit_graph",
      { repoPath: "/repo", offset: 0, limit: 500 },
      mock(),
      failed,
      mock(),
    )
    for (const source of sources) source.onerror()
    expect(failed).toHaveBeenCalledWith(UNREACHABLE)
  } finally {
    globalThis.EventSource = originalEventSource
  }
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
      { project: "/repo/.git", clientId: "browser", layout: null },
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
      await expect(
        invoke("repository_fingerprint", { repoPath: "/repo" }),
      ).rejects.toThrow("Request failed")
      expect(unauthorized).not.toHaveBeenCalled()

      status = 401
      await expect(
        invoke("repository_fingerprint", { repoPath: "/repo" }),
      ).rejects.toThrow("Request failed")
      expect(unauthorized).toHaveBeenCalledTimes(1)

      stopListening()
      await expect(
        invoke("repository_fingerprint", { repoPath: "/repo" }),
      ).rejects.toThrow("Request failed")
      expect(unauthorized).toHaveBeenCalledTimes(1)
    } finally {
      stopListening()
    }
  })
})
