import type {
  Command,
  CommandArgs,
  CommandResult,
  InvokeCommand,
  StreamResults,
} from "../lib/ipc"

type DemoResults = {
  [C in InvokeCommand]: CommandResult<C>
} & StreamResults

export type DemoHandlers = {
  [C in Command]?: (
    args: CommandArgs<C>,
  ) => DemoResults[C] | Promise<DemoResults[C]>
}

const unavailable = (command: string) => {
  throw new Error(`${command} is not available in the demo yet`)
}

export function createDispatcher(implemented: DemoHandlers) {
  const handlers = new Map<string, (args: never) => unknown>(
    Object.entries(implemented),
  )

  return async <C extends Command>(
    command: C,
    args: CommandArgs<NoInfer<C>> | undefined,
  ) => {
    const handler = handlers.get(command)
    if (!handler) return unavailable(command)
    const dispatch = handler as (
      args: object,
    ) => DemoResults[C] | Promise<DemoResults[C]>
    return structuredClone(await dispatch(structuredClone(args ?? {})))
  }
}
