import {
  Channel,
  convertFileSrc,
  invoke as invokeTauri,
} from "@tauri-apps/api/core"

export const isDesktop =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window

type Args = Record<string, unknown>
type InvokeOptions = { keepalive?: boolean }

export const UNREACHABLE =
  "Could not reach the Git Nav server. Check that `git-nav serve` is running."
const unauthorizedListeners = new Set<() => void>()

export function onUnauthorized(listener: () => void) {
  unauthorizedListeners.add(listener)
  return () => {
    unauthorizedListeners.delete(listener)
  }
}

async function invokeHttp<T>(
  command: string,
  args: Args,
  options: InvokeOptions,
): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api/${command}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
      keepalive: options.keepalive,
    })
  } catch {
    // fetch only rejects when the request never completed, so the server is down or unreachable.
    throw new Error(UNREACHABLE)
  }

  if (!response.ok) {
    if (response.status === 401) {
      unauthorizedListeners.forEach((listener) => listener())
    }
    // A dev-server proxy answers with a bodyless 502 when nothing is listening behind it.
    const message = await response.text().catch(() => "")
    throw new Error(
      message ||
        (response.status === 502 ?
          UNREACHABLE
        : `${command} failed (${response.status}).`),
    )
  }

  return response.json() as Promise<T>
}

export function invoke<T>(
  command: string,
  args: Args = {},
  options: InvokeOptions = {},
): Promise<T> {
  return isDesktop ?
      invokeTauri<T>(command, args)
    : invokeHttp<T>(command, args, options)
}

/** Where an image token minted by `diff_file` can be fetched from on this transport. */
export function imageUrl(token: string) {
  return isDesktop ?
      convertFileSrc(token, "git-nav-image")
    : `/api/diff_image/${encodeURIComponent(token)}`
}

/**
 * Delivers batches from a long-running command: a Tauri `Channel` on desktop, Server-Sent Events in
 * the browser. Returns a disposer that stops delivery to the caller.
 */
export function stream<T, Done>(
  command: string,
  args: Args,
  onBatch: (batch: T) => void,
  onError: (message: string) => void,
  onDone: (data: Done) => void,
): () => void {
  if (isDesktop) {
    let disposed = false
    const channel = new Channel<{ batch: T } | { done: Done }>((event) => {
      if (disposed) return
      if ("done" in event) {
        disposed = true
        onDone(event.done)
      } else {
        onBatch(event.batch)
      }
    })
    invokeTauri(command, { ...args, onBatch: channel }).catch(
      (message: unknown) => {
        if (disposed) return
        disposed = true
        onError(String(message))
      },
    )
    return () => {
      disposed = true
    }
  }

  const query = new URLSearchParams(
    Object.entries(args).map(([key, value]) => [key, String(value)]),
  )
  const source = new EventSource(`/api/${command}?${query}`)
  source.addEventListener("batch", (event) =>
    onBatch(JSON.parse(event.data) as T),
  )
  source.addEventListener("failed", (event) => {
    source.close()
    onError(JSON.parse(event.data) as string)
  })
  source.addEventListener("done", (event) => {
    source.close()
    onDone(JSON.parse(event.data) as Done)
  })
  // EventSource retries on its own, which would restart the whole walk after a clean finish.
  source.onerror = () => {
    if (source.readyState === EventSource.CLOSED) return
    source.close()
    onError(UNREACHABLE)
  }
  return () => source.close()
}
