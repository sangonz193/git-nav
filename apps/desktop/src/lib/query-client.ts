import { QueryClient } from "@tanstack/react-query"

import { isDesktop } from "./ipc"

// The desktop app only talks to its own backend, so being offline must not pause its requests.
const queryNetworkMode = isDesktop ? "always" : "online"

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { networkMode: queryNetworkMode },
      mutations: { networkMode: "always" },
    },
  })
}
