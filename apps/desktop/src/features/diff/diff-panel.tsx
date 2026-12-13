import type { StashEntry } from "@/lib/generated/StashEntry"
import type { Reference } from "@/lib/generated/Reference"
import type { ResolvedRevision } from "@/lib/generated/ResolvedRevision"
import type { ChangedFile } from "@/lib/generated/ChangedFile"
import type { Comparison } from "@/lib/generated/Comparison"
import type { ComparisonResult } from "@/lib/generated/ComparisonResult"
import { useStableCallback, VirtualizerContext } from "@pierre/diffs/react"
import { invoke } from "@/lib/ipc"
import {
  type LastUsedPreferencesChange,
  useLastUsedPreferences,
} from "@/lib/last-used-preferences"
import { EMPTY_TREE_REF, WORKTREE_REF } from "@/lib/repository-constants"
import type { IDockviewPanelProps } from "dockview-react"
import {
  Archive,
  ChevronDown,
  Cloud,
  Columns2,
  FilePen,
  GitBranch,
  GitCompareArrows,
  Hash,
  PanelLeft,
  RefreshCw,
  Rows3,
  SlidersHorizontal,
  Tag,
} from "lucide-react"
import {
  type ComponentType,
  type MouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"

import { Button } from "@workspace/shadcn/components/button"
import { ButtonGroup } from "@workspace/shadcn/components/button-group"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@workspace/shadcn/components/popover"
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@workspace/shadcn/components/resizable"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/shadcn/components/tooltip"
import { toast } from "sonner"
import { Hinted } from "@/components/hinted"
import {
  CountBadge,
  FoldButtons,
  LabeledRow,
  PanelHeading,
  PanelSection,
  Segmented,
  SwitchRow,
} from "@/components/view-panel"
import { SearchMenu, type SearchMenuItem } from "@/components/search-menu"
import { useTheme } from "@/components/theme-provider"
import { commitFromTuple, type Commit } from "../commit-graph/commit-graph"
import { getWorktreeStatusCache } from "../commit-graph/worktree-status-cache"
import {
  isRevisionExpression,
  searchReferences,
  worktreeRefLabels,
  type HitKind,
  type ReferenceHit,
} from "./reference-search"
import {
  branchRangeTitle,
  defaultBranchName,
  diffTitle,
  isDefaultBranch,
  rangeMarker,
  refLabel,
  selectedRefs,
  type SelectedRefs,
} from "./diff-title"
import {
  carriedFolds,
  carriedKeys,
  changedFilesLabel,
  fileIdentity,
  fileKey,
  fileName,
  initialDiffLayout,
  isFoldedFile,
  isSameComparison,
  isUnchangedRename,
  isViewedFile,
  NARROW_DIFF_PANEL_WIDTH,
  persistedDiffPanelParams,
  sameMarks,
  savedDiffFilePath,
  toggledDiffFileTree,
  WIDE_DIFF_PANEL_WIDTH,
} from "./diff-panel-state"
import { DiffFileFilter } from "./diff-file-filter"
import { FileTree } from "./diff-file-tree"
import { useFileTreeFolds } from "./use-file-tree-folds"
import { excludedTypesPresent, isExcludedType } from "./diff-file-types"
import { DiffFileRow, DiffWorkerPool } from "./diff-file-row"
import {
  changedLines,
  fileTree,
  flattenTree,
  isLargeDiff,
  useDiffLoader,
} from "./diff-files"
import { restoreDiffFileOnVisibility, useDiffScroller } from "./diff-scroller"
import { FileStat } from "./file-stat"
import type {
  DiffPanelParams,
  DiffPanelUserPreferences,
} from "@/lib/panel-params"

const SEARCH_DEBOUNCE = 120
const FINGERPRINT_INTERVAL = 2_000
const LAYOUT_OPTIONS: {
  icon: typeof Columns2
  label: string
  value: "split" | "unified"
}[] = [
  { icon: Columns2, label: "Split", value: "split" },
  { icon: Rows3, label: "Unified", value: "unified" },
]
const PICKER_MENU_WIDTH = 320

const HIT_ICONS: Record<HitKind, ComponentType<{ className?: string }>> = {
  branch: GitBranch,
  commit: GitCompareArrows,
  remote: Cloud,
  revision: Hash,
  stash: Archive,
  tag: Tag,
  worktree: FilePen,
}

type LoadedComparison = {
  comparison: Comparison
  ignoreWhitespace: boolean
  path: string
  refs: SelectedRefs
}

type PickerSide = "base" | "head"

function HeadPickerLabel({
  label,
  reference,
}: {
  label: string
  reference: string
}) {
  const shortRef = refLabel(reference)
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
      <span className="truncate">{label || "(no subject)"}</span>
      {reference !== WORKTREE_REF &&
        shortRef !== reference &&
        shortRef !== label && (
          <code className="shrink-0 text-xs text-muted-foreground">
            {shortRef}
          </code>
        )}
    </span>
  )
}

// Branches move on commit or fetch, and the working tree on any edit.
function comparisonFingerprint(path: string, head: string) {
  return Promise.all([
    invoke("repository_fingerprint", { repoPath: path }),
    head === WORKTREE_REF ?
      invoke("working_tree_fingerprint", { repoPath: path })
    : null,
  ]).then((parts) => parts.join(":"))
}

/**
 * Everything a diff side can be pointed at. Refs come from the repository rather than the graph window,
 * so a branch is reachable however far back its tip sits.
 */
function useReferenceSources(path: string, enabled: boolean, version: number) {
  const [commits, setCommits] = useState<Commit[]>([])
  const [references, setReferences] = useState<Reference[]>([])
  const [stashes, setStashes] = useState<StashEntry[]>([])

  useEffect(() => {
    if (!enabled) {
      return
    }
    let cancelled = false
    const settle = <T,>(value: T, apply: (value: T) => void) =>
      !cancelled && apply(value)
    invoke("repository_references", { repoPath: path })
      .then((value) => settle(value, setReferences))
      .catch(() => undefined)
    invoke("stash_list", { repoPath: path })
      .then((value) => settle(value, setStashes))
      .catch(() => undefined)
    invoke("reference_picker_commits", { repoPath: path })
      .then((batch) => settle(batch.map(commitFromTuple), setCommits))
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [enabled, path, version])

  return useMemo(
    () => ({ commits, references, stashes }),
    [commits, references, stashes],
  )
}

export function DiffPanel(props: IDockviewPanelProps<DiffPanelParams>) {
  const [lastUsedPreferences, rememberPreferences] = useLastUsedPreferences()
  if (!lastUsedPreferences) {
    return <section className="diff-panel" />
  }
  return (
    <DiffPanelContent
      {...props}
      lastUsedPreferences={lastUsedPreferences.diff}
      rememberPreferences={rememberPreferences}
    />
  )
}

function DiffPanelContent({
  api,
  params,
  lastUsedPreferences,
  rememberPreferences,
}: IDockviewPanelProps<DiffPanelParams> & {
  lastUsedPreferences: DiffPanelUserPreferences
  rememberPreferences: (change: LastUsedPreferencesChange) => void
}) {
  const theme = useTheme()
  const [refs, setRefs] = useState<SelectedRefs>(
    selectedRefs(
      params.baseRef,
      params.headRef,
      params.mergeBase ?? false,
      params.baseLabel,
      params.headLabel,
    ),
  )
  const [worktreePath, setWorktreePath] = useState(params.path)
  const [loadedComparison, setLoadedComparison] =
    useState<LoadedComparison | null>(null)
  const comparison = loadedComparison?.comparison ?? null
  const [notice, setNotice] = useState<
    | string
    | (Extract<ComparisonResult, { missingRef: string }> & {
        refs: SelectedRefs
      })
    | null
  >(null)
  const missingRef =
    typeof notice !== "string" && notice?.refs === refs ?
      notice.missingRef
    : null
  const error = typeof notice === "string" ? notice : missingRef
  const [userPreferences, setUserPreferences] =
    useState<DiffPanelUserPreferences>(
      () => params.userPreferences ?? lastUsedPreferences,
    )
  const [mode, setMode] = useState(userPreferences.mode ?? "split")
  const [wrap, setWrap] = useState(false)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [allExpanded, setAllExpanded] = useState<ReadonlySet<string>>(new Set())
  // The diff view keeps the gaps unfolded one at a time, and only a new view forgets them.
  const [viewGenerations, setViewGenerations] = useState<
    ReadonlyMap<string, number>
  >(new Map())
  const [handFolds, setHandFolds] = useState<ReadonlyMap<string, boolean>>(
    new Map(),
  )
  const [viewed, setViewed] = useState<ReadonlyMap<string, string>>(new Map())
  const [hideViewed, setHideViewed] = useState(
    userPreferences.hideViewed ?? false,
  )
  const [hideUnchangedRenames, setHideUnchangedRenames] = useState(
    userPreferences.hideUnchangedRenames ?? false,
  )
  const [excludedFileTypes, setExcludedFileTypes] = useState(
    userPreferences.excludedFileTypes ?? [],
  )
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(
    userPreferences.ignoreWhitespace ?? false,
  )
  const [version, setVersion] = useState(0)
  const [picker, setPicker] = useState<PickerSide | null>(null)
  const [searchInput, setSearchInput] = useState("")
  const [searchQuery, setSearchQuery] = useState("")
  const [hitIndex, setHitIndex] = useState(0)
  const [resolvedRevision, setResolvedRevision] = useState<{
    query: string
    revision: ResolvedRevision
  } | null>(null)
  const [isSidebarOpen, setIsSidebarOpen] = useState(
    userPreferences.fileTreeOpen ?? true,
  )
  const showSidebar = isSidebarOpen && missingRef === null
  const restoreFileTreeToggleFocus = useRef(false)
  const fileTreeToggleRef = useCallback((button: HTMLButtonElement | null) => {
    if (button && restoreFileTreeToggleFocus.current) {
      restoreFileTreeToggleFocus.current = false
      button.focus({ preventScroll: true })
    }
  }, [])
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(
    params.selectedFilePath ?? null,
  )
  const [isNarrow, setIsNarrow] = useState(false)
  const [isDrawerLayout, setIsDrawerLayout] = useState(false)
  const [panelWidth, setPanelWidth] = useState(0)
  const [panel, setPanel] = useState<HTMLElement | null>(null)
  const [toolbarElement, setToolbarElement] = useState<HTMLDivElement | null>(
    null,
  )
  const initializedLayout = useRef(false)
  const marksDuringLoad = useRef<Map<string, string | null> | null>(null)
  const shownFingerprint = useRef<string | null>(null)
  const userPreferencesRef = useRef(userPreferences)
  const pendingRestoredFilePath = useRef(params.selectedFilePath ?? null)
  const loadDiff = useMemo(
    () =>
      loadedComparison &&
      ((file: ChangedFile) =>
        invoke("diff_file", {
          repoPath: loadedComparison.path,
          baseSha: loadedComparison.comparison.baseSha,
          headSha: loadedComparison.comparison.headSha,
          oldPath: file.oldPath,
          newPath: file.newPath,
          isBinary: file.isBinary,
        })),
    [loadedComparison],
  )
  // Only moving an end starts the list over; a reread keeps the scroll position and the loaded diffs.
  const comparisonScope = loadedComparison?.refs ?? null
  const headSha = loadedComparison?.comparison.headSha
  const isWorktreeHead = useCallback(() => headSha === WORKTREE_REF, [headSha])
  const { entries, isOutdated, request, retryFailed } = useDiffLoader(
    fileKey,
    loadDiff,
    comparisonScope,
    comparison?.files,
    loadedComparison?.ignoreWhitespace ?? false,
    isWorktreeHead,
  )
  const worktreeStatusCache = getWorktreeStatusCache(worktreePath)
  const { currentBranch, defaultBranch, remotes, worktrees } =
    useSyncExternalStore(
      worktreeStatusCache.subscribe,
      worktreeStatusCache.getDiffSnapshot,
      worktreeStatusCache.getDiffSnapshot,
    )
  const currentWorktree = { branch: currentBranch, path: worktreePath }
  const { baseLabel, headLabel } = worktreeRefLabels(refs, currentWorktree)
  const pickerOpen = picker !== null
  const sources = useReferenceSources(worktreePath, pickerOpen, version)

  useEffect(() => {
    void worktreeStatusCache.refresh("repository", version > 0)
  }, [worktreeStatusCache, version])
  useEffect(() => {
    if (pickerOpen) void worktreeStatusCache.refresh("project")
  }, [pickerOpen, worktreeStatusCache, version])

  const changedPaths = useMemo(
    () => (comparison?.files ?? []).map(fileName),
    [comparison],
  )
  const typeAndRenameFilteredFiles = useMemo(() => {
    const excluded = new Set(excludedFileTypes)
    return (comparison?.files ?? []).filter(
      (file) =>
        !isExcludedType(fileName(file), excluded) &&
        !(hideUnchangedRenames && isUnchangedRename(file)),
    )
  }, [comparison, excludedFileTypes, hideUnchangedRenames])
  const shownFiles = useMemo(
    () =>
      hideViewed ?
        typeAndRenameFilteredFiles.filter(
          (file) => !isViewedFile(file, refs.head, viewed),
        )
      : typeAndRenameFilteredFiles,
    [hideViewed, refs.head, typeAndRenameFilteredFiles, viewed],
  )
  const tree = useMemo(() => fileTree(shownFiles), [shownFiles])
  const files = useMemo(() => flattenTree(tree), [tree])
  const shownLines = useMemo(() => changedLines(files), [files])
  const allLines = useMemo(
    () => changedLines(comparison?.files ?? []),
    [comparison],
  )
  const viewedCount = useMemo(
    () =>
      (comparison?.files ?? []).filter((file) =>
        isViewedFile(file, refs.head, viewed),
      ).length,
    [comparison, refs.head, viewed],
  )
  const unchangedRenameCount = useMemo(
    () => (comparison?.files ?? []).filter(isUnchangedRename).length,
    [comparison],
  )
  const changedCount = comparison?.files.length ?? 0
  const presentExcludedFileTypes = useMemo(
    () => excludedTypesPresent(changedPaths, excludedFileTypes),
    [changedPaths, excludedFileTypes],
  )
  const activeFilterCount =
    presentExcludedFileTypes.length +
    (hideViewed ? 1 : 0) +
    (hideUnchangedRenames ? 1 : 0)

  const isFolded = useCallback(
    (file: ChangedFile) =>
      isFoldedFile(file, refs.head, viewed, handFolds, fileKey(file)),
    [handFolds, refs.head, viewed],
  )
  const folds = useMemo(() => {
    let folded = 0
    for (const file of files) {
      if (isFolded(file)) {
        folded += 1
      }
    }
    return {
      allCollapsed: files.length > 0 && folded === files.length,
      allExpanded: files.length > 0 && folded === 0,
    }
  }, [files, isFolded])
  // Until the comparison for the current ends lands, the files on screen belong to the previous one, and
  // a fold set across all of them would be carried onto whichever files the next one happens to share.
  const isComparisonStale =
    loadedComparison !== null && loadedComparison.refs !== refs

  function toggleFileTree({ currentTarget }: MouseEvent<HTMLButtonElement>) {
    restoreFileTreeToggleFocus.current =
      !isDrawerLayout &&
      currentTarget.ownerDocument.activeElement === currentTarget
    const next = toggledDiffFileTree(
      isSidebarOpen,
      isDrawerLayout,
      userPreferencesRef.current,
    )
    if (next.preferences !== userPreferencesRef.current) {
      userPreferencesRef.current = next.preferences
      setUserPreferences(next.preferences)
      rememberPreferences({ diff: { fileTreeOpen: next.fileTreeOpen } })
    }
    setIsSidebarOpen(next.fileTreeOpen)
  }

  function setPreferredMode(mode: "split" | "unified") {
    const next = { ...userPreferencesRef.current, mode }
    userPreferencesRef.current = next
    setUserPreferences(next)
    rememberPreferences({ diff: { mode } })
    holdPlace()
    setMode(mode)
  }

  function setPreferredWrap(wrap: boolean) {
    const next = { ...userPreferencesRef.current, wrap }
    userPreferencesRef.current = next
    setUserPreferences(next)
    rememberPreferences({ diff: { wrap } })
    holdPlace()
    setWrap(wrap)
  }

  function setPreferredHideViewed(hidden: boolean) {
    const next = { ...userPreferencesRef.current, hideViewed: hidden }
    userPreferencesRef.current = next
    setUserPreferences(next)
    rememberPreferences({ diff: { hideViewed: hidden } })
    setHideViewed(hidden)
  }

  function setPreferredHideUnchangedRenames(hidden: boolean) {
    const next = { ...userPreferencesRef.current, hideUnchangedRenames: hidden }
    userPreferencesRef.current = next
    setUserPreferences(next)
    rememberPreferences({ diff: { hideUnchangedRenames: hidden } })
    setHideUnchangedRenames(hidden)
  }

  function setPreferredExcludedFileTypes(excludedFileTypes: string[]) {
    const next = { ...userPreferencesRef.current, excludedFileTypes }
    userPreferencesRef.current = next
    setUserPreferences(next)
    rememberPreferences({ diff: { excludedFileTypes } })
    setExcludedFileTypes(excludedFileTypes)
  }

  function clearFileFilters() {
    setPreferredHideViewed(false)
    setPreferredHideUnchangedRenames(false)
    setPreferredExcludedFileTypes(
      excludedFileTypes.filter(
        (type) => !presentExcludedFileTypes.includes(type),
      ),
    )
  }

  function setPreferredIgnoreWhitespace(ignoreWhitespace: boolean) {
    const next = { ...userPreferencesRef.current, ignoreWhitespace }
    userPreferencesRef.current = next
    setUserPreferences(next)
    rememberPreferences({ diff: { ignoreWhitespace } })
    setIgnoreWhitespace(ignoreWhitespace)
  }

  useEffect(() => {
    api.updateParameters(
      persistedDiffPanelParams(
        { name: params.name, path: worktreePath },
        refs,
        selectedFilePath,
        userPreferences,
      ),
    )
  }, [api, params.name, worktreePath, refs, selectedFilePath, userPreferences])

  const shouldLoad = useCallback(
    (file: ChangedFile) =>
      !isFolded(file) && (!isLargeDiff(file) || expanded.has(fileKey(file))),
    [expanded, isFolded],
  )
  const {
    activeKey,
    anchorAt,
    holdPlace,
    expansions,
    items,
    measure,
    observeCard,
    scrollToFile,
    setScroller,
    stackStyle,
    virtualizer,
  } = useDiffScroller({
    allExpanded,
    expanded,
    files,
    hasNotice: Boolean(error),
    isFolded,
    isNarrow,
    layoutKey:
      isDrawerLayout ? "drawer"
      : isNarrow ? "narrow"
      : "wide",
    keyOf: fileKey,
    panel: api,
    request,
    resetKey: comparisonScope,
    shouldLoad,
    split: mode === "split",
    wrap,
  })

  // The working tree's marks are only ever held here, so a reload has nothing to read them back from.
  useEffect(() => {
    if (refs.head === WORKTREE_REF) {
      return
    }
    let cancelled = false
    const marked = new Map<string, string | null>()
    marksDuringLoad.current = marked
    invoke("viewed_files", {
      repoPath: worktreePath,
      baseRef: refs.base,
      headRef: refs.head,
      mergeBase: refs.mergeBase,
    })
      .then((marks) => {
        if (cancelled) {
          return
        }
        const stored = new Map(marks.map((mark) => [mark.path, mark.identity]))
        // A file marked while the store was being read is the newer answer of the two.
        for (const [path, identity] of marked) {
          if (identity === null) {
            stored.delete(path)
          } else {
            stored.set(path, identity)
          }
        }
        setViewed((current) => (sameMarks(current, stored) ? current : stored))
      })
      .catch(() => undefined)
      .finally(() => {
        if (marksDuringLoad.current === marked) {
          marksDuringLoad.current = null
        }
      })
    return () => {
      cancelled = true
    }
  }, [worktreePath, refs.base, refs.head, refs.mergeBase, version])

  // Fingerprint first, so a change landing during the comparison is caught by the next poll.
  useEffect(() => {
    let cancelled = false
    let compared = false
    shownFingerprint.current = null
    // A joined fingerprint always holds a ":", so an empty string never matches one and the next poll reloads.
    const fingerprint = comparisonFingerprint(worktreePath, refs.head).catch(
      () => "",
    )
    fingerprint
      .then(() =>
        invoke("compare_refs", {
          repoPath: worktreePath,
          baseRef: refs.base,
          headRef: refs.head,
          mergeBase: refs.mergeBase,
          ignoreWhitespace,
        }),
      )
      .then((nextComparison) => {
        compared = true
        if (!cancelled) {
          if ("missingRef" in nextComparison) {
            setLoadedComparison(null)
            setNotice({ ...nextComparison, refs })
            return
          }
          const keys = nextComparison.files.map(fileKey)
          setExpanded((current) => carriedKeys(current, keys))
          setAllExpanded((current) => carriedKeys(current, keys))
          setHandFolds((current) => carriedFolds(current, keys))
          setLoadedComparison((current) =>
            (
              current?.refs === refs &&
              current.ignoreWhitespace === ignoreWhitespace &&
              current.path === worktreePath &&
              isSameComparison(current.comparison, nextComparison)
            ) ?
              current
            : {
                comparison: nextComparison,
                ignoreWhitespace,
                path: worktreePath,
                refs,
              },
          )
          setNotice(null)
        }
      })
      .catch((message: unknown) => {
        if (!cancelled) {
          setNotice(String(message))
        }
      })
      .finally(() =>
        fingerprint.then((value) => {
          if (!cancelled) {
            shownFingerprint.current = compared ? value : ""
          }
        }),
      )
    return () => {
      cancelled = true
    }
  }, [ignoreWhitespace, worktreePath, refs, version])

  useEffect(() => {
    let disposed = false
    let inFlight = false
    const poll = () => {
      const shown = shownFingerprint.current
      if (inFlight || shown === null || document.hidden || !api.isVisible) {
        return
      }
      inFlight = true
      comparisonFingerprint(worktreePath, refs.head)
        .then((fingerprint) => {
          if (
            !disposed &&
            shownFingerprint.current === shown &&
            fingerprint !== shown
          ) {
            shownFingerprint.current = null
            setVersion((current) => current + 1)
          }
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight = false
        })
    }
    const interval = window.setInterval(poll, FINGERPRINT_INTERVAL)
    window.addEventListener("focus", poll)
    const visibility = api.onDidVisibilityChange(
      ({ isVisible }) => isVisible && poll(),
    )
    return () => {
      disposed = true
      window.clearInterval(interval)
      window.removeEventListener("focus", poll)
      visibility.dispose()
    }
  }, [api, refs.head, worktreePath])

  // A drawer laid over the diff is transient, while side-by-side columns honor an explicit preference.
  useLayoutEffect(() => {
    const element = panel
    if (!element || !toolbarElement) {
      return
    }
    let narrow: boolean | null = null
    const layOut = () => {
      const width = element.getBoundingClientRect().width
      const mainWidth = toolbarElement.getBoundingClientRect().width
      // A panel that has not been laid out yet, or whose tab is hidden, measures zero. That is not a
      // width to fold the toolbar for, and it is certainly not one to settle the whole layout on.
      if (width === 0 || mainWidth === 0) {
        return
      }
      setPanelWidth(mainWidth)
      setIsNarrow(mainWidth < NARROW_DIFF_PANEL_WIDTH)
      if (!initializedLayout.current) {
        const layout = initialDiffLayout(
          width,
          userPreferencesRef.current,
          mainWidth,
        )
        setMode(layout.mode)
        setWrap(layout.wrap)
        initializedLayout.current = true
      }
      const next = width < NARROW_DIFF_PANEL_WIDTH
      if (narrow !== next) {
        setIsSidebarOpen(
          initialDiffLayout(width, userPreferencesRef.current).fileTreeOpen,
        )
        narrow = next
        setIsDrawerLayout(next)
      }
    }
    layOut()
    const observer = new ResizeObserver(layOut)
    observer.observe(element)
    observer.observe(toolbarElement)
    return () => observer.disconnect()
  }, [panel, toolbarElement])

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setSearchQuery(searchInput)
      setHitIndex(0)
    }, SEARCH_DEBOUNCE)
    return () => window.clearTimeout(timeout)
  }, [searchInput])

  // Only an expression git could resolve is worth asking about, so half-typed names never reach it. An
  // answer names the query it was for, so the one for a query that has moved on is not shown against it.
  useEffect(() => {
    if (!isRevisionExpression(searchQuery)) {
      return
    }
    let cancelled = false
    invoke("resolve_revision", {
      repoPath: worktreePath,
      revision: searchQuery.trim(),
    })
      .then(
        (revision) =>
          !cancelled && setResolvedRevision({ query: searchQuery, revision }),
      )
      .catch(() => !cancelled && setResolvedRevision(null))
    return () => {
      cancelled = true
    }
  }, [worktreePath, searchQuery])
  const revision =
    resolvedRevision?.query === searchQuery ? resolvedRevision.revision : null

  const hits = useMemo(
    () =>
      picker === null ?
        []
      : searchReferences(searchQuery, {
          ...sources,
          allowWorktree: picker === "head",
          currentWorktree: {
            branch: currentBranch,
            path: worktreePath,
          },
          revision,
          worktrees,
        }),
    [
      currentBranch,
      picker,
      revision,
      searchQuery,
      sources,
      worktreePath,
      worktrees,
    ],
  )
  const clearFileSelection = useCallback(() => {
    pendingRestoredFilePath.current = null
    setSelectedFilePath(null)
  }, [])
  const selectAheadRange = useCallback(
    (reference: string, path: string) => {
      invoke("select_branch_range", {
        repoPath: path,
        reference,
      })
        .then((selection) => {
          const selected = selectedRefs(
            selection.baseRef,
            selection.headRef,
            true,
          )
          clearFileSelection()
          setViewed(new Map())
          setHandFolds(new Map())
          setExpanded(new Set())
          setAllExpanded(new Set())
          setRefs(selected)
          setWorktreePath(path)
          api.setTitle(branchRangeTitle(selected))
        })
        .catch((message: unknown) => setNotice(String(message)))
      setPicker(null)
    },
    [api, clearFileSelection],
  )
  // Measuring a branch from where it forked moves both ends of the comparison, which is only what the
  // head end is asking for. Naming the branch it forked from is what keeps that from being a surprise.
  const forkBase = defaultBranchName(defaultBranch, remotes)
  const menuItems = useMemo(
    () =>
      hits.map((hit, index): SearchMenuItem => ({
        action:
          (
            picker !== "head" ||
            hit.branch === null ||
            isDefaultBranch(hit.branch, defaultBranch, remotes)
          ) ?
            undefined
          : {
              hint: `Changes on ${hit.label} since it forked from ${forkBase || "the default branch"}`,
              icon: GitCompareArrows,
              label: forkBase ? `vs ${forkBase}` : "vs default",
              onSelect: () =>
                selectAheadRange(
                  hit.branch as string,
                  hit.worktreePath ?? worktreePath,
                ),
            },
        detail: hit.detail,
        icon: HIT_ICONS[hit.kind],
        key: `${hit.kind}-${hit.reference}-${index}`,
        label: hit.label,
      })),
    [
      defaultBranch,
      forkBase,
      hits,
      picker,
      remotes,
      selectAheadRange,
      worktreePath,
    ],
  )

  const expandAll = useStableCallback((file: ChangedFile) =>
    setAllExpanded((current) => new Set(current).add(fileKey(file))),
  )

  const collapseUnchanged = useStableCallback((file: ChangedFile) => {
    const key = fileKey(file)
    anchorAt(key)
    const next = new Set(allExpanded)
    next.delete(key)
    setAllExpanded(next)
    setViewGenerations((current) =>
      new Map(current).set(key, (current.get(key) ?? 0) + 1),
    )
  })

  const toggleCollapsed = useStableCallback((file: ChangedFile) => {
    if (isComparisonStale) {
      return
    }
    const key = fileKey(file)
    const next = new Map(handFolds)
    next.set(key, !isFolded(file))
    anchorAt(key)
    setHandFolds(next)
  })

  // Reading a file is what folding it away means here, so the two move together. Only a file with a blob
  // behind it can be remembered, which leaves the working tree marked for as long as the tab is open.
  const toggleViewed = useStableCallback((file: ChangedFile) => {
    if (isComparisonStale) {
      return
    }
    const path = fileName(file)
    const identity = fileIdentity(file, refs.head)
    const wasViewed = isViewedFile(file, refs.head, viewed)
    const nextViewed = new Map(viewed)
    if (wasViewed) {
      nextViewed.delete(path)
    } else {
      nextViewed.set(path, identity)
    }
    marksDuringLoad.current?.set(path, wasViewed ? null : identity)
    setViewed(nextViewed)
    // The mark decides the fold, so a fold that was set by hand has been answered.
    const next = new Map(handFolds)
    next.delete(fileKey(file))
    anchorAt(fileKey(file))
    setHandFolds(next)
    if (identity) {
      invoke("set_file_viewed", {
        repoPath: worktreePath,
        baseRef: refs.base,
        headRef: refs.head,
        mergeBase: refs.mergeBase,
        path,
        identity,
        viewed: !wasViewed,
      }).catch((message: unknown) =>
        toast.error("Could not save which files were viewed.", {
          description: String(message),
        }),
      )
    }
  })
  const expandFile = useStableCallback((file: ChangedFile) =>
    setExpanded((current) => new Set(current).add(fileKey(file))),
  )
  const rowActions = useMemo(
    () => ({
      onCollapseUnchanged: collapseUnchanged,
      onExpand: expandFile,
      onExpandAll: expandAll,
      onToggleCollapsed: toggleCollapsed,
      onToggleMark: toggleViewed,
    }),
    [collapseUnchanged, expandAll, expandFile, toggleCollapsed, toggleViewed],
  )

  function collapseAll(collapse: boolean) {
    anchorAt(activeKey)
    setHandFolds(new Map(files.map((file) => [fileKey(file), collapse])))
  }

  const selectFile = useCallback(
    (file: ChangedFile) => {
      pendingRestoredFilePath.current = null
      scrollToFile(file)
      setSelectedFilePath(fileName(file))
      if (isDrawerLayout) {
        setIsSidebarOpen(false)
      }
    },
    [isDrawerLayout, scrollToFile],
  )

  useLayoutEffect(() => {
    if (!comparison) {
      return
    }
    return restoreDiffFileOnVisibility(
      api,
      files,
      pendingRestoredFilePath,
      scrollToFile,
      () => setSelectedFilePath(null),
    )
    // Switching layout rebuilds the scroller and cancels the restore scroll, so retry it.
  }, [api, comparison, files, isDrawerLayout, scrollToFile])

  useEffect(() => {
    if (api.isVisible) {
      const pendingPath = pendingRestoredFilePath.current
      setSelectedFilePath((savedPath) =>
        savedDiffFilePath(files, activeKey, pendingPath, savedPath),
      )
    }
  }, [activeKey, api, files])
  const fileSections = useMemo(() => [{ key: "changed", files: tree }], [tree])
  const folderFolds = useFileTreeFolds(fileSections)

  function openPicker(side: PickerSide) {
    setPicker(side)
    setSearchInput("")
    setSearchQuery("")
    setHitIndex(0)
  }

  // Where the ends sit cannot say whether a tab still carries the name it opened with, since a
  // comparison can be pointed back at the ends it opened from. Moving an end is what retitles the tab.
  // Moving either end of the comparison leaves behind marks, folds and expanded files that were made against
  // a different one.
  function moveRefs(next: SelectedRefs, path: string) {
    clearFileSelection()
    setViewed(new Map())
    setHandFolds(new Map())
    setExpanded(new Set())
    setAllExpanded(new Set())
    setRefs(next)
    setWorktreePath(path)
    api.setTitle(diffTitle(next, defaultBranch, remotes))
  }

  function selectHit(hit: ReferenceHit) {
    moveRefs(
      picker === "base" ?
        { ...refs, base: hit.reference, baseLabel: hit.label }
      : { ...refs, head: hit.reference, headLabel: hit.label },
      hit.worktreePath ?? worktreePath,
    )
    setPicker(null)
  }

  const isSplit = mode === "split"
  // The pair only fits the toolbar once the panel is wide; until then it sits with the other view options.
  const inlineFolds = panelWidth >= WIDE_DIFF_PANEL_WIDTH
  const foldButtons = (
    <FoldButtons
      allCollapsed={folds.allCollapsed}
      allExpanded={folds.allExpanded}
      collapseHint="Collapse all files"
      disabled={files.length === 0 || isComparisonStale}
      expandHint="Expand all files"
      onCollapse={() => collapseAll(true)}
      onExpand={() => collapseAll(false)}
      size={inlineFolds ? "icon-sm" : "icon-xs"}
    />
  )

  const emptyNotice =
    comparison &&
    files.length === 0 &&
    (changedCount === 0 ? <p className="diff-empty">No changed files</p>
    : typeAndRenameFilteredFiles.length === changedCount ?
      <p className="diff-empty flex items-center gap-3">
        {changedCount === 1 ?
          "The only changed file has been viewed"
        : `All ${changedCount.toLocaleString()} changed files have been viewed`}
        <Button
          onClick={() => setPreferredHideViewed(false)}
          size="xs"
          type="button"
          variant="outline"
        >
          Show viewed files
        </Button>
      </p>
    : <p className="diff-empty flex items-center gap-3">
        {changedCount === 1 ?
          "The only changed file is filtered out"
        : `All ${changedCount.toLocaleString()} changed files are filtered out`}
        <Button
          onClick={clearFileFilters}
          size="xs"
          type="button"
          variant="outline"
        >
          Clear filters
        </Button>
      </p>)
  const fileTreeToggle = (
    <Hinted hint={showSidebar ? "Hide changed files" : "Show changed files"}>
      <Button
        aria-expanded={showSidebar}
        aria-label="Toggle changed files"
        className="relative"
        disabled={missingRef !== null}
        onClick={toggleFileTree}
        ref={fileTreeToggleRef}
        size="icon-sm"
        type="button"
        variant="outline"
      >
        <PanelLeft />
        {!showSidebar && activeFilterCount > 0 && (
          <CountBadge count={activeFilterCount} />
        )}
      </Button>
    </Hinted>
  )
  const sidebar = (
    <nav aria-label="Changed files" className="diff-file-list">
      <header className="diff-file-total">
        {!isDrawerLayout && fileTreeToggle}
        <DiffFileFilter
          allFileTotals={
            files.length < changedCount ?
              { count: changedCount, ...allLines }
            : null
          }
          excludedTypes={excludedFileTypes}
          hideUnchangedRenames={hideUnchangedRenames}
          hideViewed={hideViewed}
          onExcludedTypesChange={setPreferredExcludedFileTypes}
          onHideUnchangedRenamesChange={setPreferredHideUnchangedRenames}
          onHideViewedChange={setPreferredHideViewed}
          unchangedRenameCount={unchangedRenameCount}
          paths={changedPaths}
          presentExcludedTypes={presentExcludedFileTypes}
          viewedCount={viewedCount}
        />
        <span className="ml-1 min-w-0 flex-1 truncate">
          {changedFilesLabel(files.length, changedCount)}
        </span>
        <FoldButtons
          allCollapsed={folderFolds.allCollapsed}
          allExpanded={folderFolds.allExpanded}
          collapseHint="Collapse all folders"
          disabled={!folderFolds.hasFolders}
          expandHint="Expand all folders"
          onCollapse={folderFolds.collapseAll}
          onExpand={folderFolds.expandAll}
          size="icon-xs"
        />
        {files.length === changedCount ?
          <FileStat
            additions={shownLines.additions}
            deletions={shownLines.deletions}
          />
        : <Hinted
            hint={`+${allLines.additions.toLocaleString()} −${allLines.deletions.toLocaleString()} across all ${changedCount.toLocaleString()} changed files`}
          >
            <span className="ml-auto flex">
              <FileStat
                additions={shownLines.additions}
                deletions={shownLines.deletions}
              />
            </span>
          </Hinted>
        }
      </header>
      <FileTree
        activeKey={activeKey}
        api={api}
        isDimmed={(file) => isViewedFile(file, refs.head, viewed)}
        keyOf={fileKey}
        onSelect={selectFile}
        folds={folderFolds}
        sections={fileSections}
      >
        {emptyNotice}
      </FileTree>
    </nav>
  )
  const diffScroll = (
    <VirtualizerContext.Provider value={virtualizer}>
      <div className="diff-view-container" ref={setScroller}>
        <div
          className="diff-file-stack"
          data-narrow={isNarrow || undefined}
          style={stackStyle}
        >
          {error && (
            <div
              className={files.length ? "absolute inset-x-0 top-0" : undefined}
              data-index={0}
              ref={files.length ? measure : undefined}
            >
              <p className="diff-empty text-destructive">
                {missingRef === null ?
                  error
                : <>
                    <code>{refLabel(missingRef)}</code> no longer exists
                  </>
                }
              </p>
            </div>
          )}
          {!comparison && !error && (
            <p className="diff-empty">Loading comparison…</p>
          )}
          {!error && emptyNotice}
          {items.map(({ file, index, last, sizeKey, top }) => {
            const key = fileKey(file)
            const isViewed = isViewedFile(file, refs.head, viewed)
            return (
              <DiffFileRow
                actions={rowActions}
                allExpanded={allExpanded.has(key)}
                collapsed={isFolded(file)}
                dimmed={isViewed}
                entry={entries[key]}
                expanded={expanded.has(key)}
                file={file}
                fileKey={key}
                expansions={expansions}
                index={index}
                key={key}
                last={last}
                markDisabled={isOutdated(file) && shouldLoad(file)}
                markLabel="Viewed"
                marked={isViewed}
                measure={measure}
                observe={observeCard}
                sizeKey={sizeKey}
                split={isSplit}
                theme={theme}
                top={top}
                viewGeneration={viewGenerations.get(key) ?? 0}
                wrap={wrap}
              />
            )
          })}
        </div>
        {files.length > 0 && <div className="diff-scroll-tail" />}
      </div>
    </VirtualizerContext.Provider>
  )

  const pickerMenu = (side: PickerSide) => (
    <PopoverContent
      align="start"
      className="w-auto p-0"
      collisionBoundary={panel}
      collisionPadding={8}
      onOpenAutoFocus={(event) => event.preventDefault()}
      style={{ width: isNarrow ? panelWidth - 16 : PICKER_MENU_WIDTH }}
    >
      <SearchMenu
        activeIndex={hitIndex}
        emptyMessage="No branch, tag, commit or revision matches"
        inputLabel={
          side === "base" ?
            "Search for a base to compare from"
          : "Search for a head to compare to"
        }
        items={menuItems}
        onActiveIndexChange={setHitIndex}
        onClose={() => setPicker(null)}
        onHighlight={setHitIndex}
        onQueryChange={setSearchInput}
        onSelect={(index) => {
          setHitIndex(index)
          selectHit(hits[index])
        }}
        placeholder="Branch, tag, commit or revision"
        query={searchInput}
      />
    </PopoverContent>
  )

  const toolbar = (
    <div className="diff-toolbar" ref={setToolbarElement}>
      {(isDrawerLayout || !showSidebar) && fileTreeToggle}
      <Popover
        onOpenChange={(open) => (open ? openPicker("base") : setPicker(null))}
        open={picker === "base"}
      >
        <PopoverTrigger asChild>
          <Button
            className={
              isNarrow ?
                "min-w-0 flex-1 justify-between"
              : "w-45 justify-between"
            }
            size="sm"
            type="button"
            variant="outline"
          >
            <span className="truncate">{baseLabel}</span>
            <ChevronDown />
          </Button>
        </PopoverTrigger>
        {pickerMenu("base")}
      </Popover>
      <Hinted
        hint={
          refs.base === EMPTY_TREE_REF ?
            "There is no fork point for an empty base."
          : refs.mergeBase ?
            `Changes on ${headLabel} since it forked from ${baseLabel}`
          : `Changes between ${baseLabel} and ${headLabel}`
        }
      >
        <span className="inline-flex">
          <Button
            aria-label="Compare since the two sides forked"
            aria-pressed={refs.mergeBase}
            disabled={refs.base === EMPTY_TREE_REF}
            onClick={() =>
              moveRefs({ ...refs, mergeBase: !refs.mergeBase }, worktreePath)
            }
            size="sm"
            type="button"
            variant="ghost"
          >
            <span className="text-muted-foreground">{rangeMarker(refs)}</span>
            {panelWidth >= WIDE_DIFF_PANEL_WIDTH &&
              (refs.mergeBase ? "Since fork" : "Direct")}
          </Button>
        </span>
      </Hinted>
      <Popover
        onOpenChange={(open) => (open ? openPicker("head") : setPicker(null))}
        open={picker === "head"}
      >
        <PopoverTrigger asChild>
          <Button
            className={
              isNarrow ?
                "min-w-0 flex-1 justify-between"
              : "w-45 justify-between"
            }
            size="sm"
            type="button"
            variant="outline"
          >
            <HeadPickerLabel label={headLabel} reference={refs.head} />
            <ChevronDown />
          </Button>
        </PopoverTrigger>
        {pickerMenu("head")}
      </Popover>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {!isNarrow && (
          <ButtonGroup>
            <Hinted hint="Show both sides">
              <Button
                aria-label="Split layout"
                aria-pressed={isSplit}
                onClick={() => setPreferredMode("split")}
                size="icon-sm"
                type="button"
                variant="outline"
              >
                <Columns2 />
              </Button>
            </Hinted>
            <Hinted hint="Show one column">
              <Button
                aria-label="Unified layout"
                aria-pressed={!isSplit}
                onClick={() => setPreferredMode("unified")}
                size="icon-sm"
                type="button"
                variant="outline"
              >
                <Rows3 />
              </Button>
            </Hinted>
          </ButtonGroup>
        )}
        {inlineFolds && foldButtons}
        <Popover>
          <Tooltip>
            <PopoverTrigger asChild>
              <TooltipTrigger asChild>
                <Button
                  aria-label="View options"
                  size={isNarrow ? "icon-sm" : "sm"}
                  type="button"
                  variant="outline"
                >
                  <SlidersHorizontal />
                  {!isNarrow && "View"}
                </Button>
              </TooltipTrigger>
            </PopoverTrigger>
            <TooltipContent>Choose how the diff is laid out</TooltipContent>
          </Tooltip>
          <PopoverContent align="end" className="w-64 gap-0 p-0">
            <PanelSection>
              <PanelHeading>Layout</PanelHeading>
              {isNarrow && (
                <LabeledRow label="Columns">
                  <Segmented
                    onChange={setPreferredMode}
                    options={LAYOUT_OPTIONS}
                    value={isSplit ? "split" : "unified"}
                  />
                </LabeledRow>
              )}
              <SwitchRow
                checked={wrap}
                id="diff-view-wrap"
                label="Wrap long lines"
                onCheckedChange={setPreferredWrap}
              />
              <SwitchRow
                checked={ignoreWhitespace}
                id="diff-view-ignore-whitespace"
                label="Ignore whitespace"
                onCheckedChange={setPreferredIgnoreWhitespace}
              />
            </PanelSection>
            {!inlineFolds && (
              <PanelSection>
                <PanelHeading>Files</PanelHeading>
                <LabeledRow label="Fold">{foldButtons}</LabeledRow>
              </PanelSection>
            )}
          </PopoverContent>
        </Popover>
        <Hinted hint="Reread this comparison">
          <Button
            aria-label="Refresh the comparison"
            onClick={() => {
              retryFailed()
              setVersion((current) => current + 1)
            }}
            size="icon-sm"
            type="button"
            variant="outline"
          >
            <RefreshCw />
          </Button>
        </Hinted>
      </div>
    </div>
  )

  const narrowContent = (
    <div className="diff-content">
      {showSidebar && (
        <div
          className="diff-drawer-backdrop"
          onClick={() => setIsSidebarOpen(false)}
        />
      )}
      {showSidebar && <div className="diff-drawer">{sidebar}</div>}
      {diffScroll}
    </div>
  )

  return (
    <DiffWorkerPool>
      <section className="diff-panel" ref={setPanel}>
        {isDrawerLayout ?
          <>
            {toolbar}
            {narrowContent}
          </>
        : <ResizablePanelGroup orientation="horizontal">
            {showSidebar && (
              <>
                <ResizablePanel defaultSize={280} maxSize={480} minSize={200}>
                  {sidebar}
                </ResizablePanel>
                <ResizableHandle />
              </>
            )}
            <ResizablePanel minSize="40%">
              <div className="diff-main">
                {toolbar}
                {diffScroll}
              </div>
            </ResizablePanel>
          </ResizablePanelGroup>
        }
      </section>
    </DiffWorkerPool>
  )
}
