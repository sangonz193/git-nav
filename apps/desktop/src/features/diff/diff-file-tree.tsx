import {
  measureElement,
  observeElementOffset,
  useVirtualizer,
} from "@tanstack/react-virtual"
import type { DockviewPanelApi } from "dockview-react"
import { ChevronDown, ChevronRight, Folder, FolderOpen } from "lucide-react"
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"

import { cn } from "@workspace/shadcn/lib/utils"
import { observeAttachedElementRect, useTabScrollTop } from "@/lib/tab-scroll"
import {
  fileTreeRange,
  visibleFileTreeRows,
  type FileTreeSection,
} from "./diff-file-tree-state"
import { statusLetter, type FileTreeNode } from "./diff-files"
import type { ChangedFile } from "./diff-panel-state"
import { FileStat, FileStatusLetter } from "./file-stat"

const TREE_PADDING = 8
const ROW_HEIGHT = 30

type FileTreeActions = {
  activeKey: string | null
  isDimmed?: (file: ChangedFile) => boolean
  keyOf: (file: ChangedFile) => string
  leading?: (file: ChangedFile) => ReactNode
  onSelect: (file: ChangedFile) => void
}

export function FileTree({
  activeKey,
  api,
  children,
  isDimmed,
  keyOf,
  leading,
  onSelect,
  sections,
}: FileTreeActions & {
  api: DockviewPanelApi
  children?: ReactNode
  sections: FileTreeSection[]
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const savedScrollTop = useTabScrollTop(api, scroller)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const [focusedKey, setFocusedKey] = useState<string | null>(null)
  const rows = useMemo(
    () => visibleFileTreeRows(sections, collapsed),
    [sections, collapsed],
  )
  const { indexes, tabStops } = useMemo(() => {
    const indexes = new Map<string, number>()
    const tabStops: number[] = []
    for (const [index, row] of rows.entries()) {
      indexes.set(row.key, index)
      if ("node" in row || row.tabbable) {
        tabStops.push(index)
      }
    }
    return { indexes, tabStops }
  }, [rows])
  const listedFolds = [...collapsed].filter((key) => indexes.has(key))
  if (listedFolds.length !== collapsed.size) {
    setCollapsed(new Set(listedFolds))
  }
  const focusedIndex =
    focusedKey === null ? -1 : (indexes.get(focusedKey) ?? -1)
  // eslint-disable-next-line react-hooks/incompatible-library -- The virtualizer exposes mutable measurements.
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    getItemKey: useCallback((index) => rows[index].key, [rows]),
    estimateSize: () => ROW_HEIGHT,
    observeElementRect: observeAttachedElementRect,
    observeElementOffset: (instance, notify) =>
      observeElementOffset(instance, (_, isScrolling) => {
        const element = instance.scrollElement
        notify(
          element?.isConnected ? element.scrollTop : savedScrollTop.current,
          isScrolling,
        )
      }),
    measureElement: (element, entry, instance) =>
      measureElement(element, entry, instance) ||
      (instance.itemSizeCache.get(
        instance.options.getItemKey(instance.indexFromElement(element)),
      ) ??
        ROW_HEIGHT),
    overscan: 8,
    useFlushSync: false,
    paddingStart: TREE_PADDING,
    rangeExtractor: useCallback(
      (range) => fileTreeRange(range, tabStops, focusedIndex),
      [tabStops, focusedIndex],
    ),
  })
  const items = virtualizer.getVirtualItems()

  useEffect(() => {
    const visibility = api.onDidVisibilityChange(({ isVisible }) => {
      if (isVisible) {
        // Detached rows can lose their resize observation without unmounting.
        scroller.current
          ?.querySelectorAll<HTMLDivElement>("[data-index]")
          .forEach(virtualizer.measureElement)
      }
    })
    return () => visibility.dispose()
  }, [api, virtualizer])

  function toggleFolder(key: string) {
    setCollapsed((current) => {
      const next = new Set(current)
      if (!next.delete(key)) {
        next.add(key)
        for (const child of next) {
          if (child.startsWith(`${key}/`)) {
            next.delete(child)
          }
        }
      }
      return next
    })
  }

  return (
    <div
      className="diff-file-tree"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocusedKey(null)
        }
      }}
      ref={scroller}
    >
      <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
        {items.map(({ index, key, start }) => {
          const row = rows[index]
          return (
            <div
              className="absolute inset-x-0"
              data-index={index}
              key={key}
              onFocus={() => setFocusedKey(row.key)}
              ref={virtualizer.measureElement}
              style={{ top: start }}
            >
              {"node" in row ?
                <FileTreeRow
                  activeKey={activeKey}
                  isDimmed={isDimmed}
                  keyOf={keyOf}
                  leading={leading}
                  level={row.level}
                  node={row.node}
                  onSelect={onSelect}
                  open={!collapsed.has(row.key)}
                  onToggle={() => toggleFolder(row.key)}
                />
              : row.content}
            </div>
          )
        })}
      </div>
      {children}
    </div>
  )
}

function FileTreeRow({
  level,
  node,
  onToggle,
  open,
  activeKey,
  isDimmed,
  keyOf,
  leading,
  onSelect,
}: FileTreeActions & {
  level: number
  node: FileTreeNode
  onToggle: () => void
  open: boolean
}) {
  const paddingLeft = 6 + level * 14

  if (node.file) {
    const file = node.file
    return (
      <div
        className={cn(
          "diff-file",
          keyOf(file) === activeKey && "is-selected",
          isDimmed?.(file) && "is-viewed",
        )}
        style={{ paddingLeft }}
      >
        {leading?.(file)}
        <button
          className="diff-file-button"
          onClick={() => onSelect(file)}
          type="button"
        >
          <FileStatusLetter letter={statusLetter(file)} />
          <span className="truncate">{node.name}</span>
          {!file.isBinary && (
            <FileStat additions={file.additions} deletions={file.deletions} />
          )}
        </button>
      </div>
    )
  }

  return (
    <button
      aria-expanded={open}
      className="diff-folder-button"
      onClick={onToggle}
      style={{ paddingLeft }}
      type="button"
    >
      {open ?
        <ChevronDown className="size-3" />
      : <ChevronRight className="size-3" />}
      {open ?
        <FolderOpen className="size-3.5" />
      : <Folder className="size-3.5" />}
      <span className="truncate">{node.name}</span>
      <FileStat additions={node.additions} deletions={node.deletions} />
    </button>
  )
}
