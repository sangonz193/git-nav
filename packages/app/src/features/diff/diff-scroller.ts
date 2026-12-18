import type { ChangedFile } from "@workspace/ipc/generated/ChangedFile"
import { Virtualizer } from "@pierre/diffs"
import { useStableCallback } from "@pierre/diffs/react"
import {
  defaultRangeExtractor,
  observeElementOffset,
  useVirtualizer,
} from "@tanstack/react-virtual"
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

import { observeAttachedElementRect, useTabScrollTop } from "@/lib/tab-scroll"
import type { DiffExpansionMemory } from "./diff-file-row"
import { isLargeDiff, viewPlaceholderHeight } from "./diff-files"
import { fileName } from "./diff-panel-state"

const FILE_HEADER_HEIGHT = 34

type Anchor = { key: string; offset: number }
type ResolveSpan = Parameters<
  Virtualizer["scrollSpanIntoView"]
>[0]["resolveSpan"]

type DiffInstance = Parameters<Virtualizer["connect"]>[1]
type OnScrollDone = NonNullable<Parameters<Virtualizer["cancelScroll"]>[0]>

// Detached by dockview, every diff swaps its lines for a placeholder, and the visibility check restores them a frame late.
export class TabVirtualizer extends Virtualizer {
  private instances = new Map<HTMLElement, DiffInstance>()
  private alignCard?: () => void

  cancelScroll(onDone?: Parameters<Virtualizer["cancelScroll"]>[0]) {
    if (!onDone) {
      this.alignCard = undefined
    }
    super.cancelScroll(onDone)
  }

  scrollToCard(resolveSpan: ResolveSpan, onDone?: OnScrollDone) {
    this.cancelScroll()
    const aim = (onDone: OnScrollDone = () => {}) => {
      this.markDOMDirty()
      this.scrollSpanIntoView({ align: "start", onDone, resolveSpan })
    }
    aim(onDone)
    let top = resolveSpan()?.top
    this.alignCard = () => {
      const next = resolveSpan()?.top
      if (next !== undefined && next !== top) {
        this.markDOMDirty()
        this.scrollTo({ behavior: "instant", top: next })
        top = next
        aim()
      }
    }
  }

  realignCard() {
    this.alignCard?.()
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
  allExpanded,
  expanded,
  files,
  hasNotice,
  isFolded,
  isNarrow,
  keyOf,
  layoutKey,
  panel,
  request,
  resetKey,
  shouldLoad,
  split,
  wrap,
}: {
  allExpanded: ReadonlySet<string>
  expanded: ReadonlySet<string>
  files: ChangedFile[]
  hasNotice: boolean
  isFolded: (file: ChangedFile) => boolean
  isNarrow: boolean
  layoutKey: unknown
  panel: Pick<DockviewPanelApi, "onDidVisibilityChange">
  keyOf: (file: ChangedFile) => string
  request: (files: ChangedFile[]) => void
  resetKey: unknown
  shouldLoad: (file: ChangedFile) => boolean
  split: boolean
  wrap: boolean
}) {
  const [virtualizer] = useState(() => new TabVirtualizer())
  const scrollElement = useRef<HTMLDivElement>(null)
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const active = useRef<string | null>(null)
  const cards = useRef(new Map<string, HTMLElement>())
  const atTop = useRef(new Set<string>())
  const nearby = useRef(new Set<string>())
  const [focusedKey, setFocusedKey] = useState<string | null>(null)
  const observers = useRef<IntersectionObserver[]>([])
  const anchor = useRef<Anchor | null>(null)
  const pendingAnchor = useRef<Anchor | null>(null)
  const restore = useStableCallback(() => {
    virtualizer.renderInView()
    scrollElement.current
      ?.querySelectorAll<HTMLElement>("[data-index]")
      .forEach(stack.measureElement)
  })
  const savedScrollTop = useTabScrollTop(
    panel,
    scrollElement,
    layoutKey,
    restore,
  )
  const expansions = useRef<DiffExpansionMemory>(new Map()).current
  const anchoredFiles = useRef(files)
  const anchoredLayout = useRef(layoutKey)
  const indexOf = useMemo(
    () => new Map(files.map((file, index) => [keyOf(file), index + 1])),
    [files, keyOf],
  )
  const slotPadding = isNarrow ? 0 : 12
  const foldedHeight = FILE_HEADER_HEIGHT + (isNarrow ? 1 : 2) + slotPadding
  const sizes = useMemo(
    () =>
      files.map((file) => {
        const key = keyOf(file)
        const folded = isFolded(file)
        const body =
          isLargeDiff(file) && !expanded.has(key) ?
            40
          : viewPlaceholderHeight(file, split)
        const height = foldedHeight + (folded ? 0 : body)
        return {
          height,
          key: JSON.stringify([key, height, split, wrap, allExpanded.has(key)]),
        }
      }),
    [allExpanded, expanded, files, foldedHeight, isFolded, keyOf, split, wrap],
  )
  // eslint-disable-next-line react-hooks/incompatible-library -- The virtualizer exposes mutable measurements.
  const stack = useVirtualizer<HTMLDivElement, HTMLElement>({
    count: files.length ? files.length + 1 : 0,
    getItemKey: useCallback(
      (index) => sizes[index - 1]?.key ?? Number(hasNotice),
      [hasNotice, sizes],
    ),
    estimateSize: (index) => sizes[index - 1]?.height ?? 0,
    getScrollElement: () => scrollElement.current,
    observeElementRect: observeAttachedElementRect,
    observeElementOffset: (instance, notify) =>
      observeElementOffset(instance, (_, isScrolling) => {
        const element = instance.scrollElement
        notify(
          element?.isConnected ? element.scrollTop : savedScrollTop.current,
          isScrolling,
        )
      }),
    // The last slot has a CSS minimum, so measure its card and add the slot padding.
    measureElement: (element, entry, instance) => {
      const index = instance.indexFromElement(element)
      const height = entry?.borderBoxSize[0]?.blockSize ?? element.offsetHeight
      return element.isConnected && height > 0 ?
          Math.round(height) + (index === 0 ? 0 : slotPadding)
        : (instance.itemSizeCache.get(instance.options.getItemKey(index)) ??
            instance.options.estimateSize(index))
    },
    overscan: 10,
    useFlushSync: false,
    onChange: (instance) => {
      const previousMeasurements = instance.measurementsCache
      instance.getTotalSize()
      // Scroll notifications already refresh measurements when calculating the range.
      const measurements = instance.measurementsCache
      if (measurements === previousMeasurements) return
      for (const [key, card] of cards.current) {
        const index = indexOf.get(key)
        const item = index === undefined ? undefined : measurements[index]
        if (item) {
          const top = `${item.start}px`
          if (card.style.top !== top) card.style.top = top
        }
      }
    },
    rangeExtractor: useCallback(
      (range) => {
        const indexes = defaultRangeExtractor(range)
        const focused =
          focusedKey === null ? undefined : indexOf.get(focusedKey)
        if (focused === undefined) return indexes
        const neighbors = [focused - 1, focused, focused + 1].filter(
          (index) => index > 0 && index <= files.length,
        )
        return [...new Set([...indexes, ...neighbors])].sort((a, b) => a - b)
      },
      [files.length, focusedKey, indexOf],
    ),
  })
  const items = stack.getVirtualItems()
  const totalSize = stack.getTotalSize()
  const lastSize = stack.measurementsCache[files.length]?.size ?? 0

  const updateActive = useStableCallback(() => {
    const scroller = scrollElement.current
    // Out of the document every card reads as off screen, which is not where the reader is.
    if (!scroller?.isConnected) {
      return
    }
    let index = -1
    for (const key of atTop.current) {
      index = Math.max(index, (indexOf.get(key) ?? 0) - 1)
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
    const key = active.current
    const card = key === null ? undefined : cards.current.get(key)
    // At the very top a notice above the cards is part of what is being read.
    anchor.current =
      key !== null && card && scroller.scrollTop > 0 ?
        { key, offset: card.offsetTop - scroller.scrollTop }
      : null
  })

  const requestNearby = useStableCallback(() => {
    const activeIndex =
      active.current === null ? 0 : (indexOf.get(active.current) ?? 0)
    const indexes = Array.from(nearby.current, (key) => indexOf.get(key) ?? 0)
      .filter((index) => index > 0)
      .sort((a, b) => a - b)
    const first = indexes.findLastIndex((index) => index < activeIndex) + 1
    request(
      loadOrder(indexes, first)
        .map((index) => files[index - 1])
        .filter(shouldLoad),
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
            if (cards.current.get(key) !== target) {
              continue
            }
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
        new IntersectionObserver(track(nearby.current, requestNearby), {
          root: scroller,
          rootMargin: `${margin}px 0px`,
        }),
      ]
      for (const card of cards.current.values()) {
        for (const observer of observers.current) {
          observer.observe(card)
        }
      }
      const resizeObserver = new ResizeObserver(() => {
        const nextHeight = scroller.clientHeight
        if (!scroller.isConnected || height === nextHeight) {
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
      const onFocus = (event: FocusEvent) => {
        const target = event.target as HTMLElement
        setFocusedKey(
          target.closest<HTMLElement>(".diff-file-slot")?.dataset.fileKey ??
            null,
        )
        virtualizer.cancelScroll()
      }
      const onBlur = (event: FocusEvent) => {
        if (!scroller.contains(event.relatedTarget as Node | null)) {
          setFocusedKey(null)
        }
      }
      scroller.addEventListener("focusin", onFocus)
      scroller.addEventListener("focusout", onBlur)
      scroller.addEventListener("scroll", capture, { passive: true })
      return () => {
        scroller.removeEventListener("focusin", onFocus)
        scroller.removeEventListener("focusout", onBlur)
        scroller.removeEventListener("scroll", capture)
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
    [capture, requestNearby, updateActive, virtualizer],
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
    expansions.clear()
    savedScrollTop.current = 0
    stack.measure()
    if (scroller) {
      scroller.scrollTop = 0
    }
  }, [expansions, resetKey, savedScrollTop, stack, virtualizer])

  // Only the app's own changes are put back here: a card folded or unfolded, or files listed above or taken out.
  useLayoutEffect(() => {
    const scroller = scrollElement.current
    const isRelisted = anchoredFiles.current !== files
    const isNewLayout = anchoredLayout.current !== layoutKey
    anchoredFiles.current = files
    anchoredLayout.current = layoutKey
    const target =
      pendingAnchor.current ??
      (isRelisted || isNewLayout ? anchor.current : null)
    pendingAnchor.current = null
    if (scroller?.isConnected && target) {
      stack.getTotalSize()
      const index = indexOf.get(target.key)
      const item =
        index === undefined ? undefined : stack.measurementsCache[index]
      if (item) {
        const offset =
          isNewLayout ? Math.max(target.offset, 1 - item.size) : target.offset
        scroller.scrollTop = item.start - offset
      }
    }
    if (isRelisted) {
      virtualizer.cancelScroll()
      updateActive()
    }
    if (isNewLayout && scroller?.isConnected) {
      virtualizer.renderInView()
    }
    virtualizer.realignCard()
    capture()
  })

  useLayoutEffect(() => {
    stack.shouldAdjustScrollPositionOnItemSizeChange = (item, _, instance) =>
      item.end <= (instance.scrollOffset ?? 0)
  }, [stack])

  useLayoutEffect(() => {
    for (const key of expansions.keys()) {
      const index = indexOf.get(key)
      if (index === undefined || isFolded(files[index - 1])) {
        expansions.delete(key)
      }
    }
  }, [expansions, files, indexOf, isFolded])

  useEffect(() => {
    requestNearby()
  }, [activeKey, files, request, requestNearby, shouldLoad])

  // A card shrinking past the point being read stays at the top.
  const anchorAt = useCallback((key: string | null) => {
    const scroller = scrollElement.current
    const card = key === null ? undefined : cards.current.get(key)
    if (scroller && key !== null && card) {
      pendingAnchor.current = {
        key,
        offset: Math.max(card.offsetTop - scroller.scrollTop, 0),
      }
    }
  }, [])

  const holdPlace = useStableCallback(() => {
    capture()
    pendingAnchor.current = anchor.current
  })

  const scrollToFile = useStableCallback(
    (file: ChangedFile, onDone?: OnScrollDone) => {
      const key = keyOf(file)
      const resolveSpan = () => {
        const card = cards.current.get(key)
        if (card?.isConnected) {
          return { top: card.offsetTop, height: card.offsetHeight }
        }
        const index = indexOf.get(key)
        const item =
          index === undefined ? undefined : stack.measurementsCache[index]
        return item && { top: item.start, height: item.size }
      }
      virtualizer.scrollToCard(resolveSpan, onDone)
    },
  )

  return {
    activeKey,
    anchorAt,
    expansions,
    holdPlace,
    observeCard,
    scrollToFile,
    setScroller,
    virtualizer,
    measure: stack.measureElement,
    stackStyle: {
      height:
        files.length ?
          `calc(${totalSize}px + max(0px, var(--diff-view-height, 0px) / 2 - ${lastSize}px))`
        : undefined,
      "--diff-slot-padding": `${slotPadding}px`,
    },
    items: items
      .filter(({ index }) => index > 0)
      .map(({ index, start }) => ({
        file: files[index - 1],
        index,
        top: start,
        last: index === files.length,
        sizeKey: sizes[index - 1].key,
      })),
  }
}
