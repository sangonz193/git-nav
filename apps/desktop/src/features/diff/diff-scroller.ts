import { Virtualizer } from "@pierre/diffs"
import { useStableCallback } from "@pierre/diffs/react"
import type { DockviewPanelApi } from "dockview-react"
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react"

import { fileName, type ChangedFile } from "./diff-panel-state"

type Anchor = { card: HTMLElement; offset: number }

type DiffInstance = Parameters<Virtualizer["connect"]>[1]
type OnScrollDone = NonNullable<Parameters<Virtualizer["cancelScroll"]>[0]>

// Detached by dockview, every diff swaps its lines for a placeholder, and the visibility check restores them a frame late.
export class TabVirtualizer extends Virtualizer {
  private instances = new Map<HTMLElement, DiffInstance>()
  private precedingCards?: ResizeObserver

  cancelScroll(onDone?: Parameters<Virtualizer["cancelScroll"]>[0]) {
    if (!onDone) {
      this.precedingCards?.disconnect()
      this.precedingCards = undefined
    }
    super.cancelScroll(onDone)
  }

  scrollToCard(card: HTMLElement, onDone?: OnScrollDone) {
    this.cancelScroll()
    const aim = (onDone: OnScrollDone = () => {}) => {
      this.markDOMDirty()
      this.scrollSpanIntoView({
        align: "start",
        onDone,
        resolveSpan: () =>
          card.isConnected ?
            { top: card.offsetTop, height: card.offsetHeight }
          : undefined,
      })
    }
    aim(onDone)
    let top = card.offsetTop
    // A diff can replace its placeholder after the virtualizer has settled its scroll request.
    this.precedingCards = new ResizeObserver(() => {
      const nextTop = card.offsetTop
      if (card.isConnected && nextTop !== top) {
        // The request below lands a frame later, which would show the card out of place until then.
        this.markDOMDirty()
        this.scrollTo({ behavior: "instant", top: nextTop })
        top = nextTop
        aim()
      }
    })
    for (
      let sibling = card.previousElementSibling;
      sibling;
      sibling = sibling.previousElementSibling
    ) {
      this.precedingCards.observe(sibling, { box: "border-box" })
    }
  }

  connect(container: HTMLElement, instance: DiffInstance) {
    this.instances.set(container, instance)
    return super.connect(container, instance)
  }

  disconnect(container: HTMLElement) {
    this.instances.delete(container)
    super.disconnect(container)
  }

  renderInView = () => {
    this.markDOMDirty()
    for (const [container, instance] of this.instances) {
      if (
        this.isInstanceVisible(
          this.getOffsetInScrollContainer(container),
          container.offsetHeight,
        )
      ) {
        instance.setVisibility(true)
      }
    }
    // Reading offsets above settled the layout, so the queued pass would otherwise redraw only diffs already in view.
    this.scrollTo({ top: this.getScrollTop() })
    this.markDOMDirty()
  }
}

// The card being read and those below it come first, since the cards above it are already off screen.
export function loadOrder<T>(items: T[], first: number) {
  return [...items.slice(first), ...items.slice(0, first).reverse()]
}

export function restoreDiffFileOnVisibility(
  panel: Pick<DockviewPanelApi, "isVisible" | "onDidVisibilityChange">,
  files: ChangedFile[],
  pendingPath: RefObject<string | null>,
  scrollToFile: (file: ChangedFile, onDone: OnScrollDone) => void,
  clearMissingFile: () => void,
) {
  let attempt = 0
  const restore = () => {
    const current = ++attempt
    if (!panel.isVisible || pendingPath.current === null) {
      return
    }
    // The scroller's visibility listener can cancel a scroll during reattachment.
    queueMicrotask(() => {
      const path = pendingPath.current
      if (current !== attempt || !panel.isVisible || path === null) {
        return
      }
      const file = files.find((candidate) => fileName(candidate) === path)
      if (!file) {
        pendingPath.current = null
        clearMissingFile()
        return
      }
      scrollToFile(file, () => {
        // A relist or remount can cancel the scroll before React runs effect cleanup.
        queueMicrotask(() => {
          if (
            current === attempt &&
            panel.isVisible &&
            pendingPath.current === path
          ) {
            pendingPath.current = null
          }
        })
      })
    })
  }
  const visibility = panel.onDidVisibilityChange(restore)
  restore()
  return () => {
    attempt += 1
    visibility.dispose()
  }
}

export function useDiffScroller({
  files,
  keyOf,
  panel,
  request,
  resetKey,
  shouldLoad,
}: {
  files: ChangedFile[]
  panel: Pick<DockviewPanelApi, "onDidVisibilityChange">
  keyOf: (file: ChangedFile) => string
  request: (files: ChangedFile[]) => void
  resetKey: unknown
  shouldLoad: (file: ChangedFile) => boolean
}) {
  const [virtualizer] = useState(() => new TabVirtualizer())
  const scrollElement = useRef<HTMLDivElement>(null)
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const active = useRef<string | null>(null)
  const cards = useRef(new Map<string, HTMLElement>())
  const atTop = useRef(new Set<string>())
  const nearby = useRef(new Set<string>())
  const [nearKeys, setNearKeys] = useState<ReadonlySet<string>>(new Set())
  const observers = useRef<IntersectionObserver[]>([])
  const anchor = useRef<Anchor | null>(null)
  const pendingAnchor = useRef<Anchor | null>(null)
  const handoff = useRef<{ key: string; offset: number } | null>(null)
  const savedScrollTop = useRef(0)
  const anchoredFiles = useRef(files)
  const indexOf = useMemo(
    () => new Map(files.map((file, index) => [keyOf(file), index])),
    [files, keyOf],
  )

  const updateActive = useStableCallback(() => {
    const scroller = scrollElement.current
    // Out of the document every card reads as off screen, which is not where the reader is.
    if (!scroller?.isConnected) {
      return
    }
    let index = -1
    for (const key of atTop.current) {
      index = Math.max(index, indexOf.get(key) ?? -1)
    }
    if (index < 0 && files.length > 0) {
      // Past the last card only the tail is left to scroll, and that still belongs to the last file.
      const last = cards.current.get(keyOf(files[files.length - 1]))
      const isPastEnd =
        last !== undefined &&
        last.getBoundingClientRect().bottom <=
          scroller.getBoundingClientRect().top + 1
      index = isPastEnd ? files.length - 1 : 0
    }
    active.current = index < 0 ? null : keyOf(files[index])
    setActiveKey(active.current)
  })

  const capture = useStableCallback(() => {
    const scroller = scrollElement.current
    if (!scroller?.isConnected) {
      return
    }
    const card =
      active.current === null ? undefined : cards.current.get(active.current)
    // At the very top a notice above the cards is part of what is being read.
    anchor.current =
      card && scroller.scrollTop > 0 ?
        { card, offset: card.offsetTop - scroller.scrollTop }
      : null
  })

  const requestNearby = useStableCallback(() => {
    const first =
      active.current === null ? 0 : (indexOf.get(active.current) ?? 0)
    request(
      loadOrder(files, first).filter(
        (file) => nearby.current.has(keyOf(file)) && shouldLoad(file),
      ),
    )
  })

  const setScroller = useCallback(
    (scroller: HTMLDivElement) => {
      scrollElement.current = scroller
      virtualizer.setup(scroller)
      const track =
        (keys: Set<string>, onChange: () => void) =>
        (entries: IntersectionObserverEntry[]) => {
          for (const { isIntersecting, target } of entries) {
            const key = (target as HTMLElement).dataset.fileKey ?? ""
            if (isIntersecting) {
              keys.add(key)
            } else {
              keys.delete(key)
            }
          }
          onChange()
        }
      const margin = virtualizer.config.intersectionObserverMargin
      const trackTop = track(atTop.current, () => {
        updateActive()
        capture()
      })
      let height = scroller.clientHeight
      // A size container on the scroller makes WebKit pull the scroll position back while diffs re-render.
      const exposeHeight = () =>
        scroller.style.setProperty("--diff-view-height", `${height}px`)
      exposeHeight()
      // Percentage margins resolve against the root's width, even on the bottom edge.
      const observeTop = () =>
        new IntersectionObserver(
          (entries, observer) => {
            if (observer === observers.current[0]) {
              trackTop(entries)
            }
          },
          { root: scroller, rootMargin: `0px 0px ${-height}px 0px` },
        )
      observers.current = [
        observeTop(),
        // Diffs load once they come as close as the diff view starts drawing them at.
        new IntersectionObserver(
          track(nearby.current, () => {
            requestNearby()
            setNearKeys(new Set(nearby.current))
          }),
          { root: scroller, rootMargin: `${margin}px 0px` },
        ),
      ]
      for (const card of cards.current.values()) {
        for (const observer of observers.current) {
          observer.observe(card)
        }
      }
      const resizeObserver = new ResizeObserver(() => {
        const nextHeight = scroller.clientHeight
        if (height === nextHeight) {
          return
        }
        height = nextHeight
        exposeHeight()
        observers.current[0].disconnect()
        const observer = observeTop()
        observers.current[0] = observer
        for (const card of cards.current.values()) {
          observer.observe(card)
        }
      })
      resizeObserver.observe(scroller)
      // A layout change mounts a new scroller, which starts at the top unless it is put on the card being read.
      const carried = handoff.current
      handoff.current = null
      const card = carried && cards.current.get(carried.key)
      if (card) {
        scroller.scrollTop = card.offsetTop - carried.offset
        virtualizer.renderInView()
      }
      const onScroll = () => {
        savedScrollTop.current = scroller.scrollTop
        capture()
      }
      const onFocus = () => virtualizer.cancelScroll()
      scroller.addEventListener("focusin", onFocus)
      scroller.addEventListener("scroll", onScroll, { passive: true })
      // Leaving the document resets the offset, so it is put back as soon as dockview reattaches the tab.
      const visibility = panel.onDidVisibilityChange(({ isVisible }) => {
        if (isVisible) {
          scroller.scrollTop = savedScrollTop.current
          virtualizer.renderInView()
        }
      })
      return () => {
        handoff.current = anchor.current && {
          key: anchor.current.card.dataset.fileKey ?? "",
          offset: anchor.current.offset,
        }
        visibility.dispose()
        scroller.removeEventListener("focusin", onFocus)
        scroller.removeEventListener("scroll", onScroll)
        resizeObserver.disconnect()
        for (const observer of observers.current) {
          observer.disconnect()
        }
        observers.current = []
        atTop.current.clear()
        nearby.current.clear()
        virtualizer.cancelScroll()
        virtualizer.cleanUp()
        scrollElement.current = null
      }
    },
    [capture, panel, requestNearby, updateActive, virtualizer],
  )

  const observeCard = useCallback((card: HTMLDivElement) => {
    const key = card.dataset.fileKey ?? ""
    cards.current.set(key, card)
    for (const observer of observers.current) {
      observer.observe(card)
    }
    return () => {
      if (cards.current.get(key) === card) {
        cards.current.delete(key)
      }
      for (const observer of observers.current) {
        observer.unobserve(card)
      }
      atTop.current.delete(key)
      nearby.current.delete(key)
    }
  }, [])

  useLayoutEffect(() => {
    const scroller = scrollElement.current
    virtualizer.cancelScroll()
    anchor.current = null
    pendingAnchor.current = null
    if (scroller) {
      scroller.scrollTop = 0
    }
  }, [resetKey, virtualizer])

  // Only the app's own changes are put back here: a card folded or unfolded, or files listed above or taken out.
  useLayoutEffect(() => {
    const scroller = scrollElement.current
    const isRelisted = anchoredFiles.current !== files
    anchoredFiles.current = files
    const target = pendingAnchor.current ?? (isRelisted ? anchor.current : null)
    pendingAnchor.current = null
    if (scroller?.isConnected && target?.card.isConnected) {
      scroller.scrollTop = target.card.offsetTop - target.offset
    }
    if (isRelisted) {
      virtualizer.cancelScroll()
      updateActive()
    }
    capture()
  })

  useEffect(() => {
    requestNearby()
  }, [activeKey, files, request, requestNearby, shouldLoad])

  // A card shrinking past the point being read stays at the top.
  const anchorAt = useCallback((key: string | null) => {
    const scroller = scrollElement.current
    const card = key === null ? undefined : cards.current.get(key)
    if (scroller && card) {
      pendingAnchor.current = {
        card,
        offset: Math.max(card.offsetTop - scroller.scrollTop, 0),
      }
    }
  }, [])

  const holdPlace = useStableCallback(() => {
    capture()
    pendingAnchor.current = anchor.current
  })

  const scrollToFile = useCallback(
    (file: ChangedFile, onDone?: OnScrollDone) => {
      const card = cards.current.get(keyOf(file))
      if (card) {
        virtualizer.scrollToCard(card, onDone)
      }
    },
    [keyOf, virtualizer],
  )

  return {
    activeKey,
    anchorAt,
    holdPlace,
    nearKeys,
    observeCard,
    scrollToFile,
    setScroller,
    virtualizer,
  }
}
