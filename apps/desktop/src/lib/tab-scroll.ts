import { observeElementRect, type Virtualizer } from "@tanstack/react-virtual"
import type { DockviewPanelApi } from "dockview-react"
import { useEffect, useRef, type RefObject } from "react"

// Dockview takes an inactive tab out of the document, where its scroller measures zero and would leave only
// the overscan rendered for the frame the tab comes back on. The size it had while in the document is the
// size it comes back to.
export function observeAttachedElementRect<
  TScrollElement extends Element,
  TItemElement extends Element,
>(
  instance: Virtualizer<TScrollElement, TItemElement>,
  cb: (rect: { width: number; height: number }) => void,
) {
  return observeElementRect(instance, (rect) => {
    if (instance.scrollElement?.isConnected) {
      cb(rect)
    }
  })
}

// Leaving the document also resets the scroll offset, so it is put back as soon as dockview reattaches the
// tab, before the frame paints. The saved offset stands in for the element's own while the tab is away.
export function useTabScrollTop(
  api: Pick<DockviewPanelApi, "onDidVisibilityChange">,
  scrollElement: RefObject<HTMLElement | null>,
  layoutKey?: unknown,
  onRestore?: () => void,
) {
  const savedScrollTop = useRef(0)
  useEffect(() => {
    const element = scrollElement.current
    if (!element) {
      return
    }
    const onScroll = () => {
      if (element.isConnected) {
        savedScrollTop.current = element.scrollTop
      }
    }
    element.addEventListener("scroll", onScroll, { passive: true })
    const visibility = api.onDidVisibilityChange(({ isVisible }) => {
      if (isVisible) {
        element.scrollTop = savedScrollTop.current
        onRestore?.()
      }
    })
    return () => {
      element.removeEventListener("scroll", onScroll)
      visibility.dispose()
    }
  }, [api, layoutKey, onRestore, scrollElement])
  return savedScrollTop
}
