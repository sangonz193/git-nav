import type { PointerEvent as ReactPointerEvent } from "react"

export const LONG_PRESS_MS = 500
const MOVE_TOLERANCE = 4

// iOS never fires contextmenu for a held finger, so a long press is timed from the pointer. The element is
// marked so the click that may follow the release does not also count as a tap.
export function startLongPress(
  event: ReactPointerEvent<HTMLElement>,
  onLongPress: () => void,
) {
  const element = event.currentTarget
  delete element.dataset.longPressed
  if (event.pointerType === "mouse" || !event.isPrimary) {
    return
  }
  const { clientX: originX, clientY: originY, pointerId } = event
  const timer = window.setTimeout(() => {
    cleanUp()
    element.dataset.longPressed = ""
    onLongPress()
  }, LONG_PRESS_MS)
  const onPointerMove = (moveEvent: PointerEvent) => {
    if (
      moveEvent.pointerId === pointerId &&
      (Math.abs(moveEvent.clientX - originX) >= MOVE_TOLERANCE ||
        Math.abs(moveEvent.clientY - originY) >= MOVE_TOLERANCE)
    ) {
      cleanUp()
    }
  }
  const onPointerEnd = (endEvent: PointerEvent) => {
    if (endEvent.pointerId === pointerId) {
      cleanUp()
    }
  }
  function cleanUp() {
    window.clearTimeout(timer)
    window.removeEventListener("pointermove", onPointerMove)
    window.removeEventListener("pointerup", onPointerEnd)
    window.removeEventListener("pointercancel", onPointerEnd)
  }
  window.addEventListener("pointermove", onPointerMove)
  window.addEventListener("pointerup", onPointerEnd)
  window.addEventListener("pointercancel", onPointerEnd)
}

export function consumeLongPress(element: HTMLElement) {
  if (!("longPressed" in element.dataset)) {
    return false
  }
  delete element.dataset.longPressed
  return true
}
