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
  useMemo,
  useRef,
  useState,
} from "react"

import { Checkbox } from "@workspace/shadcn/components/checkbox"
import { cn } from "@workspace/shadcn/lib/utils"
import {
  FileCardBody,
  FileCardHeader,
  StaticFileCardHeader,
  UnchangedFileNotice,
} from "./diff-cards"
import {
  diffMetadata,
  hasNoChangedLines,
  hasUnfoldedGap,
  isEmptyFile,
  isLargeDiff,
  viewPlaceholderHeight,
  type DiffEntry,
} from "./diff-files"
import type { ChangedFile } from "./diff-panel-state"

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

type DiffFileRowActions = {
  onCollapseUnchanged: (file: ChangedFile) => void
  onExpand: (file: ChangedFile) => void
  onExpandAll: (file: ChangedFile) => void
  onToggleCollapsed: (file: ChangedFile) => void
  onToggleMark: (file: ChangedFile) => void
}

function isExpandControlClick(event: Event) {
  return event
    .composedPath()
    .some(
      (target) =>
        target instanceof Element &&
        (target.hasAttribute("data-expand-button") ||
          target.hasAttribute("data-unmodified-lines")),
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
  isNear,
  markDisabled,
  markLabel,
  marked,
  observe,
  split,
  theme,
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
  isNear: boolean
  markDisabled: boolean
  markLabel: string
  marked: boolean
  observe: (card: HTMLDivElement) => () => void
  split: boolean
  theme: "light" | "dark"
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
            isUnfoldedByHand.current = false
            setIsGapUnfolded(false)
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
    [allExpanded, split, theme, wrap],
  )
  const observeExpandClicks = useCallback((card: HTMLElement) => {
    const onClick = (event: Event) => {
      if (diffView.current && isExpandControlClick(event)) {
        isUnfoldedByHand.current = true
        setIsGapUnfolded(hasUnfoldedGap(diffView.current))
      }
    }
    card.addEventListener("click", onClick)
    return () => card.removeEventListener("click", onClick)
  }, [])
  const isUnchangedShown = allExpanded || isGapUnfolded
  const isEmpty = entry?.state === "loaded" && isEmptyFile(entry.data)
  const canExpandAll = fileDiff !== undefined && !fileDiff.isPartial && !isEmpty
  return (
    <div className="diff-file-slot" data-file-key={fileKey} ref={observe}>
      <article
        className={cn("diff-file-card", dimmed && "is-viewed")}
        ref={observeExpandClicks}
      >
        {isNear ?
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
                setIsGapUnfolded(false)
                actions.onCollapseUnchanged(file)
              } else {
                actions.onExpandAll(file)
              }
            }}
            onToggleCollapsed={() => actions.onToggleCollapsed(file)}
          />
        : <StaticFileCardHeader
            allExpanded={isUnchangedShown}
            canExpandAll={canExpandAll}
            collapsed={collapsed}
            file={file}
            markDisabled={markDisabled}
            markLabel={markLabel}
            marked={marked}
          />
        }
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
