import type { CommandMap } from "./generated/CommandMap"

export type Command = keyof CommandMap
export type CommandArgs<C extends Command> = CommandMap[C]["args"]
export type CommandResult<C extends Command> = CommandMap[C]["result"]

export type StreamCommand = {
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
