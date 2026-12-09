import { queryOptions } from "@tanstack/react-query"
import { invoke } from "@/lib/ipc"

export type CommandLineLink = {
  path: string | null
  state: "elsewhere" | "installed" | "missing" | "unsupported"
}

export const commandLineLinkOptions = queryOptions({
  queryKey: ["command-line-link"],
  queryFn: () => invoke<CommandLineLink>("command_line_link"),
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
})
