/* eslint-disable react-refresh/only-export-components */
import * as React from "react"

import type { ColorScheme } from "@/lib/appearance"

const ThemeProviderContext = React.createContext<ColorScheme | undefined>(
  undefined,
)

function getTheme() {
  return document.documentElement.classList.contains("dark") ? "dark" : "light"
}

function subscribeToTheme(onChange: () => void) {
  window.addEventListener("themechange", onChange)
  return () => window.removeEventListener("themechange", onChange)
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const theme = React.useSyncExternalStore(subscribeToTheme, getTheme)
  return (
    <ThemeProviderContext.Provider value={theme}>
      {children}
    </ThemeProviderContext.Provider>
  )
}

export const useTheme = () => {
  const context = React.useContext(ThemeProviderContext)

  if (context === undefined) {
    throw new Error("useTheme must be used within a ThemeProvider")
  }

  return context
}
