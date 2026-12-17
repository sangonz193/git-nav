import type { ReactNode } from "react"

import { ShowSidebarControls } from "./sidebar-toggle"

// Matches a tile's tab strip and card, so the layout holds still when tabs appear.
export function EmptyTile({ children }: { children?: ReactNode }) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-(--dv-tabs-and-actions-container-height) shrink-0 items-center px-1.5">
        <ShowSidebarControls />
      </div>
      <div className="mx-1.25 mb-1.25 flex min-h-0 flex-1 items-center justify-center rounded-lg border bg-background p-8 max-md:m-0 max-md:rounded-none max-md:border-0">
        {children}
      </div>
    </div>
  )
}
