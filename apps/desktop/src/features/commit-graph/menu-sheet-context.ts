import { createContext, useContext, type ReactNode } from "react"

export type MenuSheetPageEntry = { id: string; title: ReactNode }

export type MenuSheet = {
  close: () => void
  open: (root: ReactNode, refColor?: string) => void
  pages: MenuSheetPageEntry[]
  push: (page: MenuSheetPageEntry) => void
  target: HTMLElement | null
}

export const MenuSheetContext = createContext<MenuSheet | null>(null)

export function useMenuSheet() {
  return useContext(MenuSheetContext)
}
