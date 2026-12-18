import { createContext } from "react"

export const SidebarToggleContext = createContext<{
  collapsed: boolean
  isMobile: boolean
  toggle: () => void
} | null>(null)
