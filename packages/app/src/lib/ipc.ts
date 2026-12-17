import {
  Channel,
  convertFileSrc,
  invoke as invokeTauri,
} from "@tauri-apps/api/core"

import type { CommandMap } from "./generated/CommandMap"

export const isDemo = import.meta.env.MODE === "demo"

let demoBackend: DemoBackend | undefined
const loadDemo =
  isDemo ?
    import("virtual:git-nav/demo-backend").then(
      ({ default: backend }) => (demoBackend = backend),
    )
  : null

export const isDesktop =
  !isDemo && typeof window !== "undefined" && "__TAURI_INTERNALS__" in window

export type Command = keyof CommandMap
export type CommandArgs<C extends Command> = CommandMap[C]["args"]
export type CommandResult<C extends Command> = CommandMap[C]["result"]

type StreamCommand = {
  [C in Command]: CommandMap[C] extends { event: unknown } ? C : never
}[Command]
export type InvokeCommand = Exclude<Command, StreamCommand>
type StreamEvent<C extends StreamCommand> = CommandMap[C]["event"]
type Payload<T, Key extends string> = T extends Record<Key, infer P> ? P : never
export type StreamResults = {
  [C in StreamCommand]: {
    batches: Payload<StreamEvent<C>, "batch">[]
    done: Payload<StreamEvent<C>, "done">
  }
}
export type DemoResults = {
  [C in InvokeCommand]: CommandResult<C>
} & StreamResults
export type DemoBackend = {
  invoke: <C extends Command>(
    command: C,
    args: CommandArgs<NoInfer<C>> | undefined,
  ) => Promise<DemoResults[C]>
  imageUrl: (token: string) => string
}
type Batch<C extends StreamCommand> = StreamResults[C]["batches"][number]
type Done<C extends StreamCommand> = StreamResults[C]["done"]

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
  args: Record<string, unknown>,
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

export function invoke<C extends InvokeCommand>(
  command: C,
  ...[args, options = {}]: Record<never, never> extends (
    CommandArgs<NoInfer<C>>
  ) ?
    [args?: CommandArgs<NoInfer<C>>, options?: InvokeOptions]
  : [args: CommandArgs<NoInfer<C>>, options?: InvokeOptions]
) {
  if (loadDemo) {
    return loadDemo.then((backend) => backend.invoke(command, args))
  }
  return isDesktop ?
      invokeTauri<CommandResult<C>>(command, args ?? {})
    : invokeHttp<CommandResult<C>>(command, args ?? {}, options)
}

/** Where an image token minted by `diff_file` can be fetched from on this transport. */
export function imageUrl(token: string) {
  if (isDemo) {
    if (!demoBackend) throw new Error("The demo backend is still loading.")
    return demoBackend.imageUrl(token)
  }
  return isDesktop ?
      convertFileSrc(token, "git-nav-image")
    : `/api/diff_image/${encodeURIComponent(token)}`
}

/**
 * Delivers batches from a long-running command: a Tauri `Channel` on desktop, Server-Sent Events in
 * the browser. Returns a disposer that stops delivery to the caller.
 */
export function stream<C extends StreamCommand>(
  command: C,
  args: CommandArgs<NoInfer<C>>,
  onBatch: (batch: NoInfer<Batch<C>>) => void,
  onError: (message: string) => void,
  onDone: (data: NoInfer<Done<C>>) => void,
) {
  if (loadDemo) {
    let disposed = false
    loadDemo
      .then((backend) => backend.invoke(command, args))
      .then(({ batches, done }: StreamResults[C]) => {
        for (const batch of batches) {
          if (disposed) return
          onBatch(batch)
        }
        if (!disposed) onDone(done)
      })
      .catch((error: unknown) => {
        if (!disposed)
          onError(error instanceof Error ? error.message : String(error))
      })
    return () => {
      disposed = true
    }
  }

  if (isDesktop) {
    let disposed = false
    const channel = new Channel<{ batch: Batch<C> } | { done: Done<C> }>(
      (event) => {
        if (disposed) return
        if ("done" in event) {
          disposed = true
          onDone(event.done)
        } else {
          onBatch(event.batch)
        }
      },
    )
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
    Object.entries(args)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, String(value)]),
  )
  const source = new EventSource(`/api/${command}?${query}`)
  source.addEventListener("batch", (event) =>
    onBatch(JSON.parse(event.data) as Batch<C>),
  )
  source.addEventListener("failed", (event) => {
    source.close()
    onError(JSON.parse(event.data) as string)
  })
  source.addEventListener("done", (event) => {
    source.close()
    onDone(JSON.parse(event.data) as Done<C>)
  })
  // EventSource reconnects on its own, which would restart the whole walk.
  source.onerror = () => {
    source.close()
    onError(UNREACHABLE)
  }
  return () => source.close()
}
