import { queryOptions } from "@tanstack/react-query"
import { invoke } from "@/lib/ipc"

export const commandLineLinkOptions = queryOptions({
  queryKey: ["command-line-link"],
  queryFn: () => invoke("command_line_link"),
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
})
