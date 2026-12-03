import { useRef } from "react"

import {
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  sidebarKeyboardWidth,
} from "./use-sidebar"

export function SidebarHandle({
  collapsed,
  onResize,
  width,
}: {
  collapsed: boolean
  onResize: (width: number) => void
  width: number
}) {
  const drag = useRef<{ x: number; width: number } | null>(null)
  const shownWidth = collapsed ? 0 : width

  return (
    <div
      aria-label="Resize sidebar"
      aria-orientation="vertical"
      aria-valuemax={SIDEBAR_MAX_WIDTH}
      aria-valuemin={0}
      aria-valuenow={shownWidth}
      className="group relative z-10 w-0 shrink-0 cursor-col-resize outline-none after:absolute after:inset-y-0 after:left-0 after:w-2"
      onDoubleClick={() => onResize(SIDEBAR_DEFAULT_WIDTH)}
      onKeyDown={(event) => {
        const nextWidth = sidebarKeyboardWidth(event.key, collapsed, width)
        if (nextWidth === null) return
        onResize(nextWidth)
        event.preventDefault()
      }}
      onLostPointerCapture={() => {
        drag.current = null
      }}
      onPointerDown={(event) => {
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { x: event.clientX, width: shownWidth }
      }}
      onPointerMove={(event) => {
        if (!drag.current) return
        onResize(drag.current.width + event.clientX - drag.current.x)
      }}
      role="separator"
      tabIndex={0}
    >
      <span className="pointer-events-none absolute top-1/2 left-1 h-8 w-1 -translate-1/2 rounded-full group-hover:bg-muted-foreground group-focus-visible:bg-ring group-active:bg-muted-foreground" />
    </div>
  )
}
