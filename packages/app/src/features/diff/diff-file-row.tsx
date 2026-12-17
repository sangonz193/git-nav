import type { ChangedFile } from "@workspace/ipc/generated/ChangedFile"
import type {
  FileDiffMetadata,
  FileDiff as PierreFileDiff,
} from "@pierre/diffs"
import {
  FileDiff,
  WorkerPoolContextProvider,
  type FileDiffOptions,
} from "@pierre/diffs/react"
import {
  memo,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import { Checkbox } from "@workspace/shadcn/components/checkbox"
import { cn } from "@workspace/shadcn/lib/utils"
import { FileCardBody, FileCardHeader, UnchangedFileNotice } from "./diff-cards"
import {
  diffMetadata,
  expandedHunks,
  hasNoChangedLines,
  hasUnfoldedGap,
  isEmptyFile,
  isLargeDiff,
  viewPlaceholderHeight,
  type DiffEntry,
} from "./diff-files"

const WORKER_POOL_OPTIONS = {
  workerFactory: () =>
    new Worker(
      new URL("@pierre/diffs/worker/worker-portable.js", import.meta.url),
      { type: "module" },
    ),
}
// WebKit takes seconds to compile a grammar with Shiki's default JavaScript regex engine.
const HIGHLIGHTER_OPTIONS = { preferredHighlighter: "shiki-wasm" } as const

export function DiffWorkerPool({ children }: { children: ReactNode }) {
  return (
    <WorkerPoolContextProvider
      highlighterOptions={HIGHLIGHTER_OPTIONS}
      poolOptions={WORKER_POOL_OPTIONS}
    >
      {children}
    </WorkerPoolContextProvider>
  )
}

type LineExpansion = Parameters<PierreFileDiff<unknown>["expandLine"]>[0]

export type DiffExpansionMemory = Map<
  string,
  {
    gaps?: ReturnType<typeof expandedHunks>
    lines?: WeakMap<FileDiffMetadata, LineExpansion[]>
  }
>

type DiffFileRowActions = {
  onCollapseUnchanged: (file: ChangedFile) => void
  onExpand: (file: ChangedFile) => void
  onExpandAll: (file: ChangedFile) => void
  onToggleCollapsed: (file: ChangedFile) => void
  onToggleMark: (file: ChangedFile) => void
}

function expansionControl(event: Event) {
  return event
    .composedPath()
    .find(
      (target) =>
        target instanceof Element &&
        (target.hasAttribute("data-expand-button") ||
          target.hasAttribute("data-unmodified-lines") ||
          target.hasAttribute("data-expand-line")),
    )
}

export const DiffFileRow = memo(function DiffFileRow({
  actions,
  allExpanded,
  collapsed,
  dimmed,
  entry,
  expanded,
  file,
  fileKey,
  expansions,
  index,
  last,
  markDisabled,
  markLabel,
  marked,
  measure,
  observe,
  sizeKey,
  split,
  theme,
  top,
  viewGeneration,
  wrap,
}: {
  actions: DiffFileRowActions
  allExpanded: boolean
  collapsed: boolean
  dimmed: boolean
  entry: DiffEntry | undefined
  expanded: boolean
  file: ChangedFile
  fileKey: string
  expansions: DiffExpansionMemory
  index: number
  last: boolean
  markDisabled: boolean
  markLabel: string
  marked: boolean
  measure: (node: HTMLElement | null) => void
  observe: (card: HTMLDivElement) => () => void
  sizeKey: string
  split: boolean
  theme: "light" | "dark"
  top: number
  viewGeneration: number
  wrap: boolean
}) {
  const isUnexpandedLarge = isLargeDiff(file) && !expanded
  const isDiffShown = !collapsed && !isUnexpandedLarge
  const fileDiff = useMemo(
    () =>
      isDiffShown && entry?.state === "loaded" ?
        diffMetadata(entry.data)
      : undefined,
    [entry, isDiffShown],
  )
  const [isGapUnfolded, setIsGapUnfolded] = useState(false)
  if (!fileDiff && isGapUnfolded) {
    setIsGapUnfolded(false)
  }
  const diffView = useRef<PierreFileDiff<unknown>>(null)
  const checkedDiff = useRef<FileDiffMetadata>(undefined)
  const isUnfoldedByHand = useRef(false)
  const options = useMemo(
    () =>
      ({
        diffStyle: split ? "split" : "unified",
        disableFileHeader: true,
        expandUnchanged: allExpanded,
        // Gaps only unfold from a click, so a render only checks them after one, when a reread may have moved them.
        onPostRender: (_node, view, phase) => {
          if (phase === "unmount") {
            return
          }
          if (view !== diffView.current) {
            diffView.current = view
            checkedDiff.current = view.fileDiff
            const saved = expansions.get(fileKey)
            isUnfoldedByHand.current = saved?.gaps !== undefined
            for (const [index, { fromStart, fromEnd }] of saved?.gaps ?? []) {
              if (fromStart) view.expandHunk(index, "up", fromStart)
              if (fromEnd) view.expandHunk(index, "down", fromEnd)
            }
            if (view.fileDiff) {
              for (const target of saved?.lines?.get(view.fileDiff) ?? []) {
                view.expandLine(target)
              }
            }
            setIsGapUnfolded(hasUnfoldedGap(view))
          } else if (view.fileDiff !== checkedDiff.current) {
            checkedDiff.current = view.fileDiff
            if (isUnfoldedByHand.current) {
              setIsGapUnfolded(hasUnfoldedGap(view))
            }
          }
        },
        overflow: wrap ? "wrap" : "scroll",
        themeType: theme,
      }) satisfies FileDiffOptions<unknown, unknown>,
    [allExpanded, expansions, fileKey, split, theme, wrap],
  )
  const article = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    measure(article.current)
  }, [measure, sizeKey])
  const observeExpandClicks = useCallback(
    (card: HTMLElement) => {
      const onClick = (event: Event) => {
        const view = diffView.current
        const control = expansionControl(event)
        if (!view || !(control instanceof Element)) return

        const saved = expansions.get(fileKey)
        if (control.hasAttribute("data-expand-line")) {
          const diff = view.fileDiff
          if (!diff) return
          const lines =
            saved?.lines ?? new WeakMap<FileDiffMetadata, LineExpansion[]>()
          const targets = lines.get(diff) ?? []
          const addition = control.getAttribute("data-addition-line-number")
          const deletion = control.getAttribute("data-deletion-line-number")
          targets.push({
            additionLineNumber:
              addition === null ? undefined : Number(addition),
            deletionLineNumber:
              deletion === null ? undefined : Number(deletion),
          })
          lines.set(diff, targets)
          expansions.set(fileKey, { ...saved, lines })
        } else {
          expansions.set(fileKey, {
            ...saved,
            gaps: new Map(expandedHunks(view)),
          })
          isUnfoldedByHand.current = true
          setIsGapUnfolded(hasUnfoldedGap(view))
        }
      }
      card.addEventListener("click", onClick)
      article.current = card
      return () => {
        article.current = null
        measure(null)
        card.removeEventListener("click", onClick)
      }
    },
    [expansions, fileKey, measure],
  )
  const isUnchangedShown = allExpanded || isGapUnfolded
  const isEmpty = entry?.state === "loaded" && isEmptyFile(entry.data)
  const canExpandAll = fileDiff !== undefined && !fileDiff.isPartial && !isEmpty
  return (
    <div
      className="diff-file-slot"
      data-file-key={fileKey}
      data-last-file={last || undefined}
      ref={observe}
      style={{ top: top }}
    >
      <article
        className={cn("diff-file-card", dimmed && "is-viewed")}
        data-index={index}
        ref={observeExpandClicks}
      >
        <FileCardHeader
          action={
            <label className="diff-file-card-mark">
              {markLabel}
              <Checkbox
                checked={marked}
                disabled={markDisabled}
                onCheckedChange={() => actions.onToggleMark(file)}
              />
            </label>
          }
          allExpanded={isUnchangedShown}
          canExpandAll={canExpandAll}
          collapsed={collapsed}
          file={file}
          onToggleAllExpanded={() => {
            if (isUnchangedShown) {
              const lines = expansions.get(fileKey)?.lines
              if (lines) {
                expansions.set(fileKey, { lines })
              } else {
                expansions.delete(fileKey)
              }
              setIsGapUnfolded(false)
              actions.onCollapseUnchanged(file)
            } else {
              actions.onExpandAll(file)
            }
          }}
          onToggleCollapsed={() => actions.onToggleCollapsed(file)}
        />
        {!collapsed && (
          <FileCardBody
            entry={entry}
            expanded={expanded}
            file={file}
            onExpand={() => actions.onExpand(file)}
            placeholderHeight={viewPlaceholderHeight(file, split)}
          >
            {(
              entry?.state === "loaded" &&
              fileDiff &&
              hasNoChangedLines(fileDiff) &&
              (isEmpty || !isUnchangedShown)
            ) ?
              <UnchangedFileNotice
                data={entry.data}
                onShowFile={() => actions.onExpandAll(file)}
              />
            : fileDiff && (
                <FileDiff
                  className="diff-file-view"
                  fileDiff={fileDiff}
                  key={viewGeneration}
                  options={options}
                />
              )
            }
          </FileCardBody>
        )}
      </article>
    </div>
  )
})
