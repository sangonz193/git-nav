import { QueryClient } from "@tanstack/react-query"

import { isDemo, isDesktop } from "./ipc"

// Desktop and demo requests can run offline because they use local backends.
const queryNetworkMode = isDesktop || isDemo ? "always" : "online"

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { networkMode: queryNetworkMode },
      mutations: { networkMode: "always" },
    },
  })
}
