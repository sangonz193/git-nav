import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { QueryClientProvider } from "@tanstack/react-query"

import "@workspace/shadcn/globals.css"
import { App } from "./App.tsx"
import { ThemeProvider } from "@/components/theme-provider.tsx"
import { SessionGate } from "@/features/sign-in/sign-in"
import { isDemo, isDesktop } from "@/lib/ipc"
import { createQueryClient } from "@/lib/query-client"

const queryClient = createQueryClient()

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        {isDesktop || isDemo ?
          <App />
        : <SessionGate>
            <App />
          </SessionGate>
        }
      </ThemeProvider>
    </QueryClientProvider>
  </StrictMode>,
)
