import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
} from "react"
import { flushSync } from "react-dom"

const DRAG_THRESHOLD = 12
const FLICK_SPEED = 0.5
const FLICK_WINDOW = 80
const SETTLE_DURATION = 220

type Sample = { x: number; time: number }
type Swipe = {
  id: number
  startX: number
  startY: number
  startedOpen: boolean
  samples: Sample[]
}
type Drag = {
  width: number
  panel: HTMLDivElement
  overlay: HTMLDivElement
  animations: [Animation, Animation]
}

export function sidebarSwipeIntent(
  dx: number,
  dy: number,
  startedOpen: boolean,
) {
  const travel = startedOpen ? -dx : dx
  if (travel >= DRAG_THRESHOLD && travel > Math.abs(dy) * 1.5) return "drag"
  if (
    travel <= -DRAG_THRESHOLD ||
    (Math.abs(dy) >= DRAG_THRESHOLD && Math.abs(dy) >= Math.abs(dx))
  )
    return "ignore"
  return "wait"
}

export function sidebarSwipeProgress(
  dx: number,
  width: number,
  startedOpen: boolean,
) {
  return Math.min(1, Math.max(0, (startedOpen ? 1 : 0) + dx / width))
}

export function sidebarSwipeOpen(
  progress: number,
  velocity: number,
  startedOpen: boolean,
) {
  return startedOpen ?
      progress >= 0.5 && velocity > -FLICK_SPEED
    : progress > 0.5 || velocity >= FLICK_SPEED
}

export function sidebarSwipeVelocity(samples: Sample[], release: Sample) {
  const recent = samples.find(({ time }) => time >= release.time - FLICK_WINDOW)
  return recent && release.time > recent.time ?
      (release.x - recent.x) / (release.time - recent.time)
    : 0
}

export function anotherDialogOrMenuOpen(panel: HTMLElement | null) {
  return Array.from(
    document.querySelectorAll(
      ':is([role="dialog"], [role="alertdialog"], [role="menu"])[data-state="open"]',
    ),
  ).some((element) => element !== panel)
}

export function ownsHorizontalSwipe(
  path: (EventTarget | undefined)[],
  swipeLeft: boolean,
) {
  for (const element of path) {
    if (!(element instanceof Element)) continue
    const { touchAction, overflowX, direction } = getComputedStyle(element)
    if (!swipeLeft && touchAction === "none") return true
    const range = element.scrollWidth - element.clientWidth
    if (range <= 0) continue
    if (overflowX !== "auto" && overflowX !== "scroll") continue
    const min = direction === "rtl" ? -range : 0
    const max = direction === "rtl" ? 0 : range
    if (swipeLeft ? element.scrollLeft < max : element.scrollLeft > min)
      return true
  }
  return false
}

export function useSidebarSwipe(
  enabled: boolean,
  mobileOpen: boolean,
  setMobileOpen: (open: boolean) => void,
  panelRef: RefObject<HTMLDivElement | null>,
  overlayRef: RefObject<HTMLDivElement | null>,
) {
  const stopAnimation = useRef<(() => void) | null>(null)
  const isOpen = useEffectEvent(() => mobileOpen)

  useLayoutEffect(() => {
    if (!mobileOpen || !enabled) stopAnimation.current?.()
  }, [enabled, mobileOpen])

  useEffect(() => {
    if (!enabled) return
    let swipe: Swipe | null = null
    let drag: Drag | null = null
    let settling = false
    let pointerType = ""

    function beginDrag(startedOpen: boolean) {
      if (!startedOpen) flushSync(() => setMobileOpen(true))
      const panel = panelRef.current!
      const overlay = overlayRef.current!
      const width = panel.offsetWidth
      // The gesture takes over the Sheet's enter animation before the next paint.
      for (const element of [panel, overlay]) {
        for (const animation of element.getAnimations()) animation.cancel()
      }
      const timing = { duration: SETTLE_DURATION, fill: "both" } as const
      const animations: Drag["animations"] = [
        panel.animate(
          [{ transform: "translateX(-100%)" }, { transform: "translateX(0)" }],
          timing,
        ),
        overlay.animate([{ opacity: 0 }, { opacity: 1 }], timing),
      ]
      for (const animation of animations) animation.pause()
      stopAnimation.current = () => {
        for (const animation of animations) {
          animation.onfinish = null
          animation.cancel()
        }
        swipe = null
        drag = null
        settling = false
        stopAnimation.current = null
      }
      return { width, panel, overlay, animations }
    }

    function seek(drag: Drag, dx: number, startedOpen: boolean) {
      const progress = sidebarSwipeProgress(dx, drag.width, startedOpen)
      for (const animation of drag.animations) {
        animation.currentTime = progress * SETTLE_DURATION
      }
      return progress
    }

    function settle(drag: Drag, open: boolean) {
      settling = true
      const [panelAnimation, overlayAnimation] = drag.animations
      function finish() {
        if (!open) {
          // Keep Radix from playing its exit animation after the panel is hidden.
          drag.panel.style.animationName = "none"
          drag.overlay.style.animationName = "none"
          flushSync(() => setMobileOpen(false))
        } else {
          stopAnimation.current?.()
        }
      }
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        finish()
        return
      }
      panelAnimation.onfinish = finish
      for (const animation of [overlayAnimation, panelAnimation]) {
        animation.playbackRate = open ? 1 : -1
        if (animation.currentTime === (open ? SETTLE_DURATION : 0)) {
          animation.finish()
        } else {
          animation.play()
        }
      }
    }

    function cancel() {
      if (swipe && drag) settle(drag, swipe.startedOpen)
      swipe = null
    }

    function onPointerDown(event: PointerEvent) {
      pointerType = event.pointerType
    }

    function onStart(event: TouchEvent) {
      if (settling) return
      if (event.touches.length !== 1) {
        cancel()
        return
      }
      const touch = event.touches[0]
      const startedOpen = isOpen()
      const panel = panelRef.current
      const path = event.composedPath()
      if (
        pointerType === "pen" ||
        ("touchType" in touch && touch.touchType === "stylus") ||
        // Android's back gesture owns the screen edge, so opening starts anywhere.
        (startedOpen && (!panel || !path.includes(panel))) ||
        anotherDialogOrMenuOpen(panel) ||
        ownsHorizontalSwipe(path, startedOpen)
      )
        return
      swipe = {
        id: touch.identifier,
        startX: touch.clientX,
        startY: touch.clientY,
        startedOpen,
        samples: [{ x: touch.clientX, time: event.timeStamp }],
      }
    }

    function onMove(event: TouchEvent) {
      if (!swipe) return
      const touch = event.touches[0]
      if (touch.identifier !== swipe.id) return
      const dx = touch.clientX - swipe.startX
      if (!drag) {
        const intent = sidebarSwipeIntent(
          dx,
          touch.clientY - swipe.startY,
          swipe.startedOpen,
        )
        if (intent === "wait") return
        if (
          intent === "ignore" ||
          document.querySelector("[data-tab-dragging]") ||
          isOpen() !== swipe.startedOpen ||
          anotherDialogOrMenuOpen(panelRef.current)
        ) {
          swipe = null
          return
        }
        drag = beginDrag(swipe.startedOpen)
      }
      seek(drag, dx, swipe.startedOpen)
      swipe.samples = swipe.samples.filter(
        ({ time }) => time >= event.timeStamp - FLICK_WINDOW,
      )
      swipe.samples.push({ x: touch.clientX, time: event.timeStamp })
    }

    function onEnd(event: TouchEvent) {
      if (!swipe) return
      const touch = event.changedTouches[0]
      if (touch.identifier !== swipe.id) return
      if (drag) {
        const progress = seek(
          drag,
          touch.clientX - swipe.startX,
          swipe.startedOpen,
        )
        const velocity = sidebarSwipeVelocity(swipe.samples, {
          x: touch.clientX,
          time: event.timeStamp,
        })
        settle(
          drag,
          anotherDialogOrMenuOpen(panelRef.current) ?
            swipe.startedOpen
          : sidebarSwipeOpen(progress, velocity, swipe.startedOpen),
        )
      }
      swipe = null
    }

    const options = { capture: true, passive: true }
    document.addEventListener("pointerdown", onPointerDown, options)
    document.addEventListener("touchstart", onStart, options)
    document.addEventListener("touchmove", onMove, options)
    document.addEventListener("touchend", onEnd, options)
    document.addEventListener("touchcancel", cancel, options)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, options)
      document.removeEventListener("touchstart", onStart, options)
      document.removeEventListener("touchmove", onMove, options)
      document.removeEventListener("touchend", onEnd, options)
      document.removeEventListener("touchcancel", cancel, options)
      stopAnimation.current?.()
    }
  }, [enabled, setMobileOpen, panelRef, overlayRef])
}
