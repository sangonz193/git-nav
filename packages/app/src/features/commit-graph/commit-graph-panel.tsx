import type { CompletedOperation } from "@workspace/ipc/generated/CompletedOperation"
import type { RefUpdate } from "@workspace/ipc/generated/RefUpdate"
import {
  columnResizingFeature,
  columnSizingFeature,
  createColumnHelper,
  tableFeatures,
  useTable,
} from "@tanstack/react-table"
import { observeElementOffset, useVirtualizer } from "@tanstack/react-virtual"
import { useMutation, useQuery } from "@tanstack/react-query"
import { showErrorToast } from "@/lib/error-toast"
import { isMacOS } from "@/lib/platform"
import { invoke } from "@/lib/ipc"
import {
  useLastUsedPreferences,
  type LastUsedPreferences,
  type LastUsedPreferencesChange,
} from "@/lib/last-used-preferences"
import {
  openPullRequest,
  openWorktree,
  type WorktreeTarget,
} from "@/lib/navigation"
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@workspace/shadcn/components/avatar"
import { Button } from "@workspace/shadcn/components/button"
import { useIsMobile } from "@workspace/shadcn/hooks/use-mobile"
import { cn } from "@workspace/shadcn/lib/utils"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@workspace/shadcn/components/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@workspace/shadcn/components/dropdown-menu"
import { toast } from "sonner"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/shadcn/components/tooltip"
import type { IDockviewPanelProps } from "dockview-react"
import {
  ArrowDown,
  ArrowUp,
  ChevronsDownUp,
  ChevronsUpDown,
} from "lucide-react"
import {
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type TouchEvent as ReactTouchEvent,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"

import { BranchCleanupDialog } from "./branch-cleanup-dialog"
import { BranchFastForwardDialog } from "./branch-fast-forward-dialog"
import {
  clampGraphWidth,
  commitSelection,
  defaultBranchHistory,
  displayRefs,
  fitGraphWidth,
  GRAPH_HEADER_HEIGHT,
  GRAPH_WIDTH,
  githubAvatarUrl,
  graphChunks,
  initials,
  isCurrentCheckout,
  laneColor,
  LANE_WIDTH,
  chipsContainSelectedRef,
  persistedGraphPanelParams,
  refName,
  relativeDate,
  stackParent,
  unpushedHashes,
  unpushedLanes,
  visibleChipCount,
  type Commit,
  type Selection,
} from "./commit-graph"
import {
  appendGraphRows,
  CHIP_KINDS,
  activeFilterCount,
  branchFilterMetadataKey,
  branchFiltersKey,
  commitChips,
  DEFAULT_BRANCH_FILTERS,
  isMarkedCommit,
  graphLayout,
  hasChips,
  isRunHeader,
  isRunRow,
  layoutCommitY,
  layoutRowAt,
  layoutRowHeight,
  rowIndexOfCommit,
  ROW_HEIGHT,
  useViewConfig,
  type BranchFilters,
  type ChipContext,
  type GraphLayout,
  type GraphRow,
  type GraphRows,
  type SearchHit,
  type ViewConfig,
  type ViewConfigChange,
} from "./commit-graph-view"
import { Hinted } from "@/components/hinted"
import { chipClassName } from "./chip-body"
import { CommitGraphLanes } from "./commit-graph-lanes"
import { OperationDialog } from "./commit-operation-menu"
import {
  clearConflictPredictions,
  type DialogRequest,
} from "./commit-operations"
import type { GraphPanelParams } from "@/lib/panel-params"
import { observeAttachedElementRect, useTabScrollTop } from "@/lib/tab-scroll"
import { copyToClipboard } from "@/lib/clipboard"
import { diffTabs } from "./diff-tabs"
import { GraphFilterStrip, GraphToolbar } from "./graph-toolbar"
import { RowContextMenuBody } from "./row-context-menu"
import { NARROW_SHEET_PANEL_WIDTH, SelectionSheet } from "./selection-sheet"
import { LONG_PRESS_MS } from "./long-press"
import {
  chipMenuEntry,
  dropdownMenuComponents,
  listMenuComponents,
} from "./menu-sections"
import { MenuSheetProvider } from "./menu-sheet"
import { useMenuSheet } from "./menu-sheet-context"
import { overflowTooltip, rowChip, type ChipMenuContext } from "./row-chips"
import { useBranchCleanup } from "./use-branch-cleanup"
import { useBranchFastForward } from "./use-branch-fast-forward"
import { useGraphData } from "./use-graph-data"
import { useGraphSearch } from "./use-graph-search"
import { rangeSelection, useGraphSelection } from "./use-graph-selection"
import { repositoryReferencesOptions } from "./use-repository-references"
import {
  CONTEXT_MENU_MIN_WIDTH,
  DROPDOWN_MENU_MIN_WIDTH,
} from "@/lib/menu-width"

const EMPTY_COMMITS: Commit[] = []
const DRAG_THRESHOLD = 4
const AUTOSCROLL_EDGE = 24
const AUTOSCROLL_STEP = 18
const COMPACT_LANE_WIDTH = LANE_WIDTH / 2
const COMPACT_GRAPH_SHARE = 0.2
const COMPACT_SHA_WIDTH = 64
const UNDO_TOAST_DURATION = 10_000
const ROW_CLASS =
  "absolute inset-x-0 top-0 grid items-center border-b border-b-[color-mix(in_oklch,var(--foreground)_4%,transparent)] select-none [-webkit-touch-callout:none] *:min-w-0 *:pr-[16px] *:pl-[8px] *:whitespace-nowrap hover:bg-[color-mix(in_oklch,var(--foreground)_4%,transparent)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&>:not(:first-child)]:truncate"
// The left and right padding ROW_CLASS gives each cell.
const ROW_CELL_PADDING = 24
// Painted as an image so the hover and selection colours still show beneath it.
const ROW_STRIPE_CLASS = "bg-linear-to-b from-foreground/3 to-foreground/3"
const GRAPH_CELL_CLASS = "relative h-full"
const SELECTION_HANDLE_CLASS =
  "absolute inset-x-2.5 z-2 h-0.5 touch-none cursor-ns-resize rounded-[2px] border-none border-current bg-foreground/45 p-0 after:absolute after:inset-x-0 after:-inset-y-[9px] pointer-coarse:h-[3px] pointer-coarse:after:-inset-y-[14.5px]"

function getPixelRatio() {
  return window.devicePixelRatio
}

function subscribeToPixelRatio(notify: () => void) {
  let query = window.matchMedia(`(resolution: ${getPixelRatio()}dppx)`)
  function onChange() {
    query.removeEventListener("change", onChange)
    query = window.matchMedia(`(resolution: ${getPixelRatio()}dppx)`)
    query.addEventListener("change", onChange)
    notify()
  }
  query.addEventListener("change", onChange)
  return () => query.removeEventListener("change", onChange)
}

const commitTableFeatures = tableFeatures({
  columnSizingFeature,
  columnResizingFeature,
})
const commitColumnHelper = createColumnHelper<
  typeof commitTableFeatures,
  Commit
>()
const commitColumns = commitColumnHelper.columns([
  commitColumnHelper.accessor("subject", {
    header: "Commit",
    maxSize: 1_600,
    minSize: 400,
    size: 760,
  }),
  commitColumnHelper.accessor("author", {
    header: "Author",
    maxSize: 360,
    minSize: 100,
    size: 180,
  }),
  commitColumnHelper.accessor("date", {
    header: "Date",
    maxSize: 180,
    minSize: 80,
    size: 124,
  }),
  commitColumnHelper.accessor("hash", {
    header: "Commit",
    maxSize: 160,
    minSize: 68,
    size: 96,
  }),
])

export function CommitGraphPanel(props: IDockviewPanelProps<GraphPanelParams>) {
  const [config, updateConfig] = useViewConfig()
  const [lastUsedPreferences, rememberPreferences] = useLastUsedPreferences()
  const operationToastId = `commit-graph-operation-${props.api.id}`
  // Switching worktrees remounts the content, so the undo its toast holds lives here to refresh the graph shown by then.
  const lastOperation = useRef(0)
  const pendingUndos = useRef(new Set<number>())
  const refreshShownGraph = useRef(() => {})
  const { mutate: mutateUndo } = useMutation({
    mutationFn: ({
      repoPath,
      updates,
    }: {
      operation: number
      repoPath: string
      updates: RefUpdate[]
    }) => invoke("undo_ref_updates", { repoPath, updates }),
    onSuccess: (_, { operation }) => {
      pendingUndos.current.delete(operation)
      // A later operation's toast reuses the id.
      if (operation === lastOperation.current) toast.dismiss(operationToastId)
      refreshShownGraph.current()
    },
    onError: (message, { operation }) => {
      pendingUndos.current.delete(operation)
      showErrorToast("Could not undo.", message)
    },
  })
  const showOperationToast = useCallback(
    (summary: string, repoPath: string, updates: RefUpdate[]) => {
      const operation = ++lastOperation.current
      toast(summary, {
        action:
          updates.length > 0 ?
            {
              label: "Undo",
              onClick: (event) => {
                event.preventDefault()
                if (pendingUndos.current.has(operation)) return
                pendingUndos.current.add(operation)
                mutateUndo({ operation, repoPath, updates })
              },
            }
          : undefined,
        duration: UNDO_TOAST_DURATION,
        id: operationToastId,
      })
    },
    [mutateUndo, operationToastId],
  )
  const registerGraphRefresh = useCallback((refresh: () => void) => {
    refreshShownGraph.current = refresh
  }, [])
  if (!config || !lastUsedPreferences) {
    return (
      <main className="relative flex h-full flex-col overflow-hidden bg-background" />
    )
  }
  return (
    <MenuSheetProvider>
      <CommitGraphPanelContent
        key={props.params.path}
        {...props}
        config={config}
        lastUsedPreferences={lastUsedPreferences.graph}
        registerGraphRefresh={registerGraphRefresh}
        rememberPreferences={rememberPreferences}
        showOperationToast={showOperationToast}
        updateConfig={updateConfig}
      />
    </MenuSheetProvider>
  )
}

function CommitGraphPanelContent({
  api,
  containerApi,
  params,
  config,
  lastUsedPreferences,
  registerGraphRefresh,
  rememberPreferences,
  showOperationToast,
  updateConfig,
}: IDockviewPanelProps<GraphPanelParams> & {
  config: ViewConfig
  lastUsedPreferences: LastUsedPreferences["graph"]
  registerGraphRefresh: (refresh: () => void) => void
  rememberPreferences: (change: LastUsedPreferencesChange) => void
  showOperationToast: (
    summary: string,
    repoPath: string,
    updates: RefUpdate[],
  ) => void
  updateConfig: (change: ViewConfigChange) => void
}) {
  const [error, setError] = useState<string | null>(null)
  const mobile = useIsMobile()
  const menuSheet = useMenuSheet()
  useQuery({
    ...repositoryReferencesOptions(params.path),
    enabled: mobile,
    notifyOnChangeProps: [],
  })
  const cleanOptions = config.cleanOptions
  const [request, setRequest] = useState<DialogRequest | null>(null)
  const [columnGraphWidth, setGraphWidth] = useState(GRAPH_WIDTH)
  const pixelRatio = useSyncExternalStore(subscribeToPixelRatio, getPixelRatio)
  const [isResizingGraph, setIsResizingGraph] = useState(false)
  const [columnSizing, setColumnSizing] = useState<Record<string, number>>(
    () => params.userPreferences?.columnWidths ?? {},
  )
  const [collapseUnmarked, setCollapseUnmarked] = useState(
    params.userPreferences?.collapseUnmarked ??
      lastUsedPreferences.collapseUnmarked ??
      true,
  )
  // A filter is a task rather than a preference, so it starts clear on every open.
  const [filters, setFilters] = useState<BranchFilters>(DEFAULT_BRANCH_FILTERS)
  const [detailsExpanded, setDetailsExpanded] = useState(
    params.userPreferences?.detailsExpanded ??
      lastUsedPreferences.detailsExpanded ??
      false,
  )
  // A collapsed run is opened by the commit it starts at, which survives the refresh that rebuilds the runs.
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(() => new Set())
  const scrollElement = useRef<HTMLDivElement>(null)
  const pendingScrollHash = useRef<string | null>(null)
  const [scroll, setScroll] = useState({
    height: 0,
    width: 0,
    scrollbarHeight: 0,
  })
  const [sheetPeekHeight, setSheetPeekHeight] = useState(0)
  const compact = scroll.width > 0 && scroll.width < NARROW_SHEET_PANEL_WIDTH
  const laneWidth = compact ? COMPACT_LANE_WIDTH : LANE_WIDTH
  const headerHeight = compact ? 0 : GRAPH_HEADER_HEIGHT
  const savedScrollTop = useTabScrollTop(api, scrollElement)
  const {
    branchSync,
    commits,
    graphOffset,
    graphVersion,
    hasOlderCommits,
    isGraphWindowLoading,
    pullRequestVersion,
    pullRequests,
    refreshGraph,
    refreshWorktreeStatus,
    remoteNames,
    remotes,
    repository,
    setGraphOffset,
    squashMergeInferences,
    stashes,
    stashesByBase,
    sync,
    worktreeState,
    worktrees,
    worktreesByHead,
  } = useGraphData({
    onError: setError,
    repoPath: params.path,
  })
  const persistSelection = useCallback(
    (selectedCommitHashes: string[]) =>
      api.updateParameters(
        persistedGraphPanelParams(
          params.name,
          params.path,
          selectedCommitHashes,
          {
            collapseUnmarked,
            columnWidths: columnSizing,
            detailsExpanded,
          },
        ),
      ),
    [
      api,
      collapseUnmarked,
      columnSizing,
      detailsExpanded,
      params.name,
      params.path,
    ],
  )
  const {
    beginUserSelection,
    canSelectRange,
    clearSelection,
    rangeDrag,
    rowTarget,
    selectCommit,
    selectCommitFromKeyboard,
    selectRangeTo,
    selectRef,
    selectedHashes,
    selectedRef,
    selection,
    selectionEdges,
    selectionRange,
    setRangeDrag,
    setSelectedRef,
    setSelectionRange,
  } = useGraphSelection({
    branchSync,
    commits,
    defaultBranch: repository?.defaultBranch ?? null,
    isGraphWindowLoading,
    persist: persistSelection,
    persistedHashes: params.selectedCommitHashes,
    pullRequests,
    remotes,
    worktreesByHead,
  })
  const table = useTable({
    columnResizeMode: "onChange",
    onColumnSizingChange: setColumnSizing,
    data: EMPTY_COMMITS,
    features: commitTableFeatures,
    columns: commitColumns,
    state: { columnSizing },
  })
  const fittedGraphWidth = useMemo(
    () => fitGraphWidth(commits, laneWidth),
    [commits, laneWidth],
  )
  const graphWidth =
    compact ?
      Math.min(fittedGraphWidth, Math.round(scroll.width * COMPACT_GRAPH_SHARE))
    : columnGraphWidth
  const columnTemplate = table
    .getAllLeafColumns()
    .map((column) => `${column.getSize()}px`)
    .join(" ")
  const rowColumns = `${graphWidth}px ${compact ? "minmax(0, 1fr)" : columnTemplate}`
  const refBudget =
    compact ?
      scroll.width - graphWidth - ROW_CELL_PADDING - COMPACT_SHA_WIDTH
    : table.getAllLeafColumns()[0].getSize() - ROW_CELL_PADDING
  const tableWidth = compact ? 0 : graphWidth + table.getTotalSize()
  const commitIndexesByHash = useMemo(
    () => new Map(commits.map((commit, index) => [commit.hash, index])),
    [commits],
  )
  const defaultHistory = useMemo(
    () => defaultBranchHistory(commits, repository?.defaultBranch),
    [commits, repository?.defaultBranch],
  )
  const currentCheckoutIndex = useMemo(
    () => commits.findIndex((commit) => isCurrentCheckout(commit.refs)),
    [commits],
  )

  const search = useGraphSearch({ commits, remotes, stashesByBase })
  const openSearch = useEffectEvent(search.open)
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!api.isActive || event.key !== "f" || event.shiftKey || event.altKey)
        return
      const modifier =
        isMacOS(window.navigator.userAgent) ?
          event.metaKey && !event.ctrlKey
        : event.ctrlKey && !event.metaKey
      if (
        modifier &&
        !document.querySelector(
          '[data-state="open"]:is([data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="sheet-content"])',
        )
      ) {
        event.preventDefault()
        openSearch()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [api])
  const unpushed = useMemo(
    () => unpushedHashes(commits, remotes),
    [commits, remotes],
  )
  const unpushedLaneMasks = useMemo(
    () => unpushedLanes(commits, unpushed),
    [commits, unpushed],
  )
  const chipContext = useMemo<ChipContext>(
    () => ({
      branchSync,
      chipKinds: config.chipKinds,
      defaultBranch: repository?.defaultBranch ?? null,
      filters,
      pullRequests,
      remotes,
      stashesByBase,
      worktreesByHead,
    }),
    [
      branchSync,
      config.chipKinds,
      filters,
      pullRequests,
      remotes,
      repository?.defaultBranch,
      stashesByBase,
      worktreesByHead,
    ],
  )
  // Worktrees and stashes are re-read on a timer and land as fresh maps every time, so what a run collapses
  // on is held by its contents. Rebuilding the rows for a poll that changed nothing would walk the whole
  // history every few seconds.
  const marksKey = useMemo(
    () =>
      [
        // Branch pairing assumes origin while remotes are loading.
        JSON.stringify(remoteNames ?? null),
        repository?.defaultBranch,
        CHIP_KINDS.filter((kind) => config.chipKinds[kind]).join(","),
        branchFiltersKey(filters),
        branchFilterMetadataKey(filters, branchSync, pullRequests),
        [...stashesByBase.keys()].sort().join(","),
        [...worktreesByHead.keys()].sort().join(","),
      ].join("|"),
    [
      branchSync,
      config.chipKinds,
      filters,
      pullRequests,
      remoteNames,
      repository?.defaultBranch,
      stashesByBase,
      worktreesByHead,
    ],
  )
  // Rows exist only while runs are being collapsed. Without them a row is a commit, which is what the rest of
  // the panel already reads its indexes as.
  const rowsCache = useRef<{
    commits: Commit[]
    marksKey: string
    revealed: ReadonlySet<string>
    value: GraphRows
  } | null>(null)
  const graphRows = useMemo(() => {
    if (!collapseUnmarked) {
      rowsCache.current = null
      return null
    }
    const cache = rowsCache.current
    // A batch only ever adds to the end of the graph, so the rows already built stand and only the new tail
    // is scanned. Rebuilding them per batch would walk the whole history once for every five hundred commits.
    const continues =
      cache !== null &&
      cache.marksKey === marksKey &&
      cache.revealed === revealed &&
      commits.length >= cache.commits.length &&
      commits[cache.commits.length - 1] ===
        cache.commits[cache.commits.length - 1]
    const value = appendGraphRows(
      continues ? cache.value : null,
      commits,
      (commit) => isMarkedCommit(commit, chipContext),
      (hash) => revealed.has(hash),
    )
    rowsCache.current = { commits, marksKey, revealed, value }
    return value
  }, [chipContext, collapseUnmarked, commits, marksKey, revealed])
  const rows = graphRows?.rows ?? null
  const hasRevealedRuns = graphRows?.hasRevealedRuns ?? false
  const rowCount = rows ? rows.length : commits.length
  const commitIndexAtRow = useCallback(
    (row: number) => (rows ? (rows[row]?.index ?? 0) : row),
    [rows],
  )
  const rowOfCommit = useCallback(
    (index: number) => (rows ? rowIndexOfCommit(rows, index) : index),
    [rows],
  )
  // Unchanged metadata polls should avoid a full history scan.
  const layoutCache = useRef<{
    commits: Commit[]
    marksKey: string
    rows: GraphRow[] | null
    value: GraphLayout
  } | null>(null)
  const layout = useMemo(() => {
    const cache = layoutCache.current
    if (
      cache?.commits === commits &&
      cache.rows === rows &&
      cache.marksKey === marksKey
    ) {
      return cache.value
    }
    const value = graphLayout(commits, rows, (commit) =>
      hasChips(commit, chipContext),
    )
    layoutCache.current = { commits, marksKey, rows, value }
    return value
  }, [chipContext, commits, marksKey, rows])
  const expandedSheet = selection !== null && detailsExpanded
  const expandedSheetHeight = Math.floor(scroll.height * 0.7) + sheetPeekHeight
  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollElement.current,
    estimateSize: (index) => layoutRowHeight(layout, index),
    // The virtualizer invalidates estimates when the getItemKey function changes.
    getItemKey: useCallback(
      (index: number) => {
        const row = rows?.[index]
        const hash = commits[row ? row.index : index]?.hash ?? index
        const key = isRunRow(row) ? `run-${hash}` : hash
        return `${key}:${layoutRowHeight(layout, index)}`
      },
      [commits, layout, rows],
    ),
    observeElementRect: observeAttachedElementRect,
    observeElementOffset: (instance, notify) =>
      observeElementOffset(instance, (_, isScrolling) => {
        const element = instance.scrollElement
        // The scroll-end timer may still carry the offset from before a graph swap.
        notify(
          element?.isConnected ? element.scrollTop : savedScrollTop.current,
          isScrolling,
        )
      }),
    // A fast scroll is painted ahead of the main thread, so a viewport of rows waits on each side.
    overscan: Math.ceil(Math.max(0, scroll.height - headerHeight) / ROW_HEIGHT),
    // Room past the last row reserves the expanded sheet, otherwise half the viewport, so rows can clear it.
    paddingEnd: Math.max(
      0,
      expandedSheet ? expandedSheetHeight : (
        Math.floor((scroll.height - headerHeight) / 2)
      ),
    ),
    scrollMargin: headerHeight,
    scrollPaddingStart: headerHeight,
  })
  const view = {
    commits,
    rows,
    layout,
    graphOffset,
    filters,
    revealed,
    collapseUnmarked,
    chipKinds: config.chipKinds,
  }
  const viewport = useRef(view)
  const previous = viewport.current
  let restoredScrollTop: number | undefined
  if (previous.graphOffset !== graphOffset) {
    restoredScrollTop = 0
  } else if (
    (previous.commits !== commits ||
      previous.rows !== rows ||
      previous.layout !== layout) &&
    previous.revealed === revealed &&
    previous.collapseUnmarked === collapseUnmarked &&
    // Refolding can hide the commit at the current scroll anchor.
    (!collapseUnmarked ||
      (previous.filters === filters && previous.chipKinds === config.chipKinds))
  ) {
    const element = scrollElement.current
    const top =
      element?.isConnected ? element.scrollTop : savedScrollTop.current
    const row = layoutRowAt(previous.layout, top)
    const anchor = isRunHeader(previous.rows?.[row]) ? row + 1 : row
    const commit =
      previous.commits[previous.rows ? previous.rows[anchor]?.index : anchor]
    const index = commit && commitIndexesByHash.get(commit.hash)
    let nextTop = top
    if (top > 0 && index !== undefined) {
      const nextRow = rowOfCommit(index)
      const nextHeight = layoutRowHeight(layout, nextRow)
      const offsetFromAnchor = top - previous.layout[anchor]
      const nextOffset =
        nextHeight < layoutRowHeight(previous.layout, anchor) ?
          Math.min(offsetFromAnchor, nextHeight - 1)
        : offsetFromAnchor
      nextTop = layout[nextRow] + nextOffset
    }
    const maxTop = rowVirtualizer.getTotalSize() + headerHeight - scroll.height
    restoredScrollTop = Math.max(0, Math.min(nextTop, maxTop))
  }
  if (restoredScrollTop !== undefined) {
    // Set the range before React reconciles the keyed rows and their menus.
    rowVirtualizer.scrollOffset = restoredScrollTop
  }
  const virtualRows = rowVirtualizer.getVirtualItems()
  const virtualScrollTop = rowVirtualizer.scrollOffset ?? 0
  const currentCheckoutRow =
    currentCheckoutIndex === -1 ? -1 : rowOfCommit(currentCheckoutIndex)
  // The brackets are drawn on rows while the drag they adjust is anchored on commits, so an endpoint carries both.
  const selectionRowEdges = selectionEdges && {
    bottom: rowOfCommit(selectionEdges.bottom),
    bottomCommit: selectionEdges.bottom,
    top: rowOfCommit(selectionEdges.top),
    topCommit: selectionEdges.top,
  }
  const checkoutScrollDirection =
    currentCheckoutRow === -1 || scroll.height === 0 ? null
    : layout[currentCheckoutRow + 1] < virtualScrollTop ? "up"
    : (
      layout[currentCheckoutRow] + headerHeight >=
      virtualScrollTop + scroll.height
    ) ?
      "down"
    : null
  const squashMergeEdges = useMemo(() => {
    if (squashMergeInferences.length === 0) {
      return []
    }
    const commitY = (index: number) =>
      headerHeight + layoutCommitY(layout, rows, rowOfCommit(index))
    return squashMergeInferences.flatMap(([branchHash, targetHash]) => {
      const branchIndex = commitIndexesByHash.get(branchHash)
      const targetIndex = commitIndexesByHash.get(targetHash)
      if (branchIndex === undefined || targetIndex === undefined) {
        return []
      }
      return [
        {
          branchLane: commits[branchIndex].lane,
          branchY: commitY(branchIndex),
          isLocal: unpushed.has(branchHash),
          targetLane: commits[targetIndex].lane,
          targetY: commitY(targetIndex),
        },
      ]
    })
  }, [
    commitIndexesByHash,
    commits,
    headerHeight,
    layout,
    rowOfCommit,
    rows,
    squashMergeInferences,
    unpushed,
  ])
  const fetchMutation = useMutation({
    mutationFn: () => sync.refresh("manual"),
    onMutate: () => setError(null),
    onSuccess: (status) => {
      refreshGraph()
      setError(
        [status.fetch.error, status.pullRequests.error]
          .filter(Boolean)
          .join("; ") || null,
      )
    },
    onError: (message) => setError(String(message)),
  })
  const { mutate: mutateWorktree } = useMutation({
    mutationFn: ({ path, target }: { path: string; target: WorktreeTarget }) =>
      openWorktree(path, target),
    onError: (message) =>
      showErrorToast("Could not open the worktree.", message),
  })
  const { mutate: mutatePullRequest } = useMutation({
    mutationFn: (url: string) => openPullRequest(url),
    onError: (message) =>
      showErrorToast("Could not open the pull request.", message),
  })
  useLayoutEffect(() => {
    registerGraphRefresh(() => {
      refreshWorktreeStatus("all", undefined, true)
      refreshGraph()
    })
  }, [refreshGraph, refreshWorktreeStatus, registerGraphRefresh])
  const {
    openCommitDiff,
    openRangeDiff,
    openRefDiff,
    openStashDiff,
    openWorktreeGraph,
    openWorkingTree,
    openWorktreeDiff,
  } = useMemo(
    () =>
      diffTabs({
        containerApi,
        defaultBranch: repository?.defaultBranch ?? null,
        name: params.name,
        panel: api.id,
        remotes: remotes ?? [],
        repoPath: params.path,
      }),
    [
      api.id,
      containerApi,
      params.name,
      params.path,
      remotes,
      repository?.defaultBranch,
    ],
  )
  const cleanup = useBranchCleanup({
    cleanOptions,
    graphVersion,
    pullRequestVersion,
    refreshGraph,
    repoPath: params.path,
    worktreeState,
  })
  const fastForward = useBranchFastForward({
    cleanOptions,
    graphVersion,
    pullRequestVersion,
    onCompleted: onOperationCompleted,
    repoPath: params.path,
    worktreeState,
  })

  const updateScroll = useCallback(() => {
    const element = scrollElement.current
    if (!element?.isConnected) {
      return
    }
    setScroll({
      height: element.clientHeight,
      width: element.clientWidth,
      scrollbarHeight: element.offsetHeight - element.clientHeight,
    })
  }, [])

  useEffect(() => {
    const element = scrollElement.current
    if (!element) {
      return
    }
    const observer = new ResizeObserver(updateScroll)
    observer.observe(element)
    updateScroll()
    return () => observer.disconnect()
  }, [updateScroll])

  // Opening a run moves every row below it, so the commit that asked for the scroll is followed to its new place.
  useEffect(() => {
    const hash = pendingScrollHash.current
    if (!hash) {
      return
    }
    const index = commitIndexesByHash.get(hash)
    if (index === undefined) {
      return
    }
    pendingScrollHash.current = null
    rowVirtualizer.scrollToIndex(rowOfCommit(index), {
      align: detailsExpanded ? "start" : "center",
    })
  }, [commitIndexesByHash, detailsExpanded, rowOfCommit, rowVirtualizer])

  useLayoutEffect(() => {
    viewport.current = view
    if (restoredScrollTop === undefined) return
    savedScrollTop.current = restoredScrollTop
    const element = scrollElement.current
    if (element?.isConnected && element.scrollTop !== restoredScrollTop) {
      element.scrollTop = restoredScrollTop
    }
  })

  function startGraphResize(
    event: ReactMouseEvent<HTMLElement> | ReactTouchEvent<HTMLElement>,
  ) {
    const originX =
      "touches" in event ? event.touches[0].clientX : event.clientX
    const originWidth = graphWidth
    setIsResizingGraph(true)

    const onMove = (moveEvent: MouseEvent | TouchEvent) => {
      const clientX =
        "touches" in moveEvent ?
          moveEvent.touches[0]?.clientX
        : moveEvent.clientX
      if (clientX !== undefined) {
        setGraphWidth(clampGraphWidth(originWidth + clientX - originX))
      }
    }

    const onEnd = () => {
      window.removeEventListener("mousemove", onMove)
      window.removeEventListener("mouseup", onEnd)
      window.removeEventListener("touchmove", onMove)
      window.removeEventListener("touchend", onEnd)
      setIsResizingGraph(false)
    }

    window.addEventListener("mousemove", onMove)
    window.addEventListener("mouseup", onEnd)
    window.addEventListener("touchmove", onMove)
    window.addEventListener("touchend", onEnd)
  }

  // A commit inside a collapsed run has no row of its own, so the run it sits in is opened and the scroll
  // waits for the rows that opening it produces.
  const scrollToCommit = useCallback(
    (index: number) => {
      const row = rowOfCommit(index)
      if (rows && rows[row]?.hidden > 0) {
        const start = commits[rows[row].index].hash
        pendingScrollHash.current = commits[index].hash
        setRevealed((current) => new Set(current).add(start))
        return
      }
      rowVirtualizer.scrollToIndex(row, {
        align: detailsExpanded ? "start" : "center",
      })
    },
    [commits, detailsExpanded, rowOfCommit, rows, rowVirtualizer],
  )

  function foldGraph(collapse: boolean) {
    const top =
      commits[
        commitIndexAtRow(
          layoutRowAt(layout, scrollElement.current?.scrollTop ?? 0),
        )
      ]
    pendingScrollHash.current = top?.hash ?? null
    setRevealed(new Set())
    setCollapseUnmarked(collapse)
  }

  const expandDetails = useCallback(
    (expanded: boolean) => {
      setDetailsExpanded(expanded)
      rememberPreferences({ graph: { detailsExpanded: expanded } })
    },
    [rememberPreferences],
  )

  // A side of the fold pair that already reads as pressed has nothing left to do, and folding again would
  // rebuild the rows and move the scroll under them.
  function collapseUnmarkedCommits(collapse: boolean) {
    if (collapse ? collapseUnmarked && !hasRevealedRuns : !collapseUnmarked) {
      return
    }
    foldGraph(collapse)
    rememberPreferences({ graph: { collapseUnmarked: collapse } })
  }

  // A filter that hides labels without folding the rows between them reads as labels going missing, so
  // narrowing the graph brings the collapse with it. A run revealed before the filter would run on past the
  // label that ended it once that label is hidden, so the graph is folded afresh even when already collapsed.
  function updateFilters(change: Partial<BranchFilters>) {
    const next = { ...filters, ...change }
    if (
      activeFilterCount(next) > 0 &&
      activeFilterCount(filters) === 0 &&
      (!collapseUnmarked || revealed.size > 0)
    ) {
      foldGraph(true)
    }
    setFilters(next)
  }

  function toggleRun(hashes: string[], reveal: boolean) {
    setRevealed((current) => {
      const next = new Set(current)
      if (reveal) {
        hashes.forEach((hash) => next.add(hash))
      } else {
        hashes.forEach((hash) => next.delete(hash))
      }
      return next
    })
  }

  function activateSearchHit(hit: SearchHit) {
    const commit = commits[hit.commitIndex]
    if (!commit) {
      return
    }
    beginUserSelection()
    if (hit.kind === "commit" || hit.kind === "stash") {
      setSelectedRef(null)
      setSelectionRange({ anchorHash: commit.hash, focusHash: commit.hash })
    } else {
      const ref = displayRefs(commit.refs, {
        branchSync,
        defaultBranch: repository?.defaultBranch ?? null,
        pullRequests,
        remotes,
        worktrees: worktreesByHead.get(commit.hash),
      }).find(
        (candidate) =>
          candidate.kind === hit.kind && refName(candidate) === hit.label,
      )
      if (ref) {
        setSelectionRange(null)
        setSelectedRef({ ref, sha: commit.hash })
      }
    }
    scrollToCommit(hit.commitIndex)
  }

  function showGraphWindow(offset: number) {
    beginUserSelection()
    setSelectedRef(null)
    setSelectionRange(null)
    setGraphOffset(offset)
  }

  const canSelectCommitByHash = useCallback(
    (hash: string) => commitIndexesByHash.has(hash),
    [commitIndexesByHash],
  )
  const selectCommitByHash = useCallback(
    (hash: string) => {
      const index = commitIndexesByHash.get(hash)
      if (index === undefined) {
        return
      }
      selectCommit(commits[index])
      scrollToCommit(index)
    },
    [commitIndexesByHash, commits, scrollToCommit, selectCommit],
  )
  const commitByHash = useCallback(
    (hash: string) => {
      const index = commitIndexesByHash.get(hash)
      return index === undefined ? null : (commits[index] ?? null)
    },
    [commitIndexesByHash, commits],
  )

  function scrollToCurrentCheckout() {
    if (currentCheckoutIndex === -1) {
      return
    }
    scrollToCommit(currentCheckoutIndex)
  }

  const copyText = useCallback(async (value: string) => {
    try {
      await copyToClipboard(value)
    } catch (message) {
      showErrorToast("Could not copy to the clipboard.", message)
    }
  }, [])

  function onOperationCompleted(result: CompletedOperation) {
    setRequest(null)
    showOperationToast(result.summary, params.path, result.updates)
    clearConflictPredictions()
    refreshWorktreeStatus("all", undefined, true)
    refreshGraph()
  }

  function startRangeDrag(
    event: ReactPointerEvent<HTMLElement>,
    index: number,
    anchorIndex?: number,
  ) {
    const scroll = scrollElement.current
    if (
      event.button !== 0 ||
      !scroll ||
      (event.target as HTMLElement).closest(".commit-ref")
    ) {
      return
    }
    // A menu opened from this row renders in a portal, and React bubbles its events back through here,
    // so a click on a menu item would otherwise start a drag anchored on the row behind it.
    if (!event.currentTarget.contains(event.target as Node)) {
      return
    }
    // Dragging a finger across the rows scrolls the graph, so touch only adjusts a range from a handle.
    if (anchorIndex === undefined && event.pointerType !== "mouse") {
      return
    }
    beginUserSelection()
    setSelectedRef(null)
    const selectionAnchorIndex =
      anchorIndex ??
      (event.shiftKey && selectionRange ?
        commits.findIndex((commit) => commit.hash === selectionRange.anchorHash)
      : index)
    const rangeAnchorIndex =
      selectionAnchorIndex === -1 ? index : selectionAnchorIndex
    const originX = event.clientX
    const originY = event.clientY
    const anchorHash = commits[rangeAnchorIndex].hash
    let focusHash = commits[index].hash
    let pointerY = event.clientY
    let dragging = false
    let frame: number | null = null

    // A refresh can move rows during a drag.
    const dragToPointer = () => {
      const { commits, layout, rows } = viewport.current
      const row = layoutRowAt(
        layout,
        scroll.scrollTop +
          pointerY -
          scroll.getBoundingClientRect().top -
          headerHeight,
      )
      focusHash =
        commits[rows ? (rows[row]?.index ?? 0) : row]?.hash ?? focusHash
      setRangeDrag({ anchorHash, focusHash })
    }

    const autoScroll = () => {
      const rect = scroll.getBoundingClientRect()
      // The sticky header covers the top row of the scroll box.
      const overTop = pointerY - (rect.top + headerHeight + AUTOSCROLL_EDGE)
      const overBottom = pointerY - (rect.bottom - AUTOSCROLL_EDGE)
      const distance =
        overTop < 0 ? overTop
        : overBottom > 0 ? overBottom
        : 0
      if (distance !== 0) {
        scroll.scrollTop += Math.max(
          -AUTOSCROLL_STEP,
          Math.min(AUTOSCROLL_STEP, distance),
        )
        dragToPointer()
      }
      frame = requestAnimationFrame(autoScroll)
    }

    const onPointerMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== event.pointerId) {
        return
      }
      pointerY = moveEvent.clientY
      if (!dragging) {
        if (
          Math.abs(moveEvent.clientX - originX) < DRAG_THRESHOLD &&
          Math.abs(moveEvent.clientY - originY) < DRAG_THRESHOLD
        ) {
          return
        }
        dragging = true
        window.getSelection()?.removeAllRanges()
        frame = requestAnimationFrame(autoScroll)
      }
      dragToPointer()
    }

    const cleanUp = () => {
      window.removeEventListener("pointermove", onPointerMove)
      window.removeEventListener("pointerup", onPointerUp)
      window.removeEventListener("pointercancel", onPointerCancel)
      window.getSelection()?.removeAllRanges()
      if (frame !== null) {
        cancelAnimationFrame(frame)
      }
    }

    const onPointerUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== event.pointerId) {
        return
      }
      cleanUp()
      // A refresh can move a different commit under a stationary pointer.
      const range = { anchorHash, focusHash }
      if (rangeSelection(viewport.current.commits, range)) {
        setSelectionRange(range)
      } else if (anchorIndex === undefined && !event.shiftKey) {
        setSelectionRange(null)
      }
      setRangeDrag(null)
    }

    // A touch that turns into a system gesture never reports a pointerup.
    const onPointerCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId !== event.pointerId) {
        return
      }
      cleanUp()
      setRangeDrag(null)
    }

    window.addEventListener("pointermove", onPointerMove)
    window.addEventListener("pointerup", onPointerUp)
    window.addEventListener("pointercancel", onPointerCancel)
  }

  function showRowMenuSheet(commit: Commit, index: number) {
    menuSheet?.open(
      <RowContextMenuBody
        canSelectRange={canSelectRange}
        chips={commitChips(commit, chipContext)}
        commit={commit}
        components={listMenuComponents}
        index={index}
        menus={menus}
        selectRangeTo={selectRangeTo}
        targetForRow={rowTarget}
      />,
      laneColor(commit.lane),
    )
  }

  function startTouchPress(
    event: ReactPointerEvent<HTMLElement>,
    commit: Commit,
    index: number,
    touchOpensDetails: boolean,
  ) {
    if (
      event.pointerType === "mouse" ||
      !event.isPrimary ||
      rowVirtualizer.isScrolling ||
      !event.currentTarget.contains(event.target as Node) ||
      (event.target as HTMLElement).closest(".commit-ref")
    ) {
      return
    }
    const { clientX: originX, clientY: originY, pointerId } = event
    if (mobile || touchOpensDetails) {
      // Keeps the context menu from starting its own long press.
      event.preventDefault()
    }
    const timer = window.setTimeout(() => {
      cleanUp()
      if (mobile) {
        showRowMenuSheet(commit, index)
        return
      }
      if (!touchOpensDetails) {
        return
      }
      if (!selectedHashes.has(commit.hash)) {
        selectCommit(commit)
      }
      setDetailsExpanded(true)
      // The expanded sheet covers the lower rows, so the pressed one moves above it.
      rowVirtualizer.scrollToIndex(rowOfCommit(index), { align: "start" })
    }, LONG_PRESS_MS)

    const cleanUp = () => {
      window.clearTimeout(timer)
      window.removeEventListener("pointermove", onPointerMove)
      window.removeEventListener("pointerup", onPointerUp)
      window.removeEventListener("pointercancel", cleanUp)
      window.removeEventListener("contextmenu", cleanUp, true)
    }
    const onPointerMove = (moveEvent: PointerEvent) => {
      if (
        moveEvent.pointerId === pointerId &&
        (Math.abs(moveEvent.clientX - originX) >= DRAG_THRESHOLD ||
          Math.abs(moveEvent.clientY - originY) >= DRAG_THRESHOLD)
      ) {
        cleanUp()
      }
    }
    const onPointerUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) {
        return
      }
      cleanUp()
      selectCommit(commit)
    }

    window.addEventListener("pointermove", onPointerMove)
    window.addEventListener("pointerup", onPointerUp)
    window.addEventListener("pointercancel", cleanUp)
    if (!touchOpensDetails) {
      window.addEventListener("contextmenu", cleanUp, true)
    }
  }

  const triggerWorktree = useCallback(
    (path: string, target: WorktreeTarget) => mutateWorktree({ path, target }),
    [mutateWorktree],
  )
  const commitTarget = useCallback(
    (sha: string) => {
      const index = commitIndexesByHash.get(sha)
      return index === undefined ? null : commitSelection(commits, index, index)
    },
    [commitIndexesByHash, commits],
  )
  const findStackParent = useCallback(
    (branch: string, sha: string) =>
      stackParent(commits, commitIndexesByHash, defaultHistory, branch, sha),
    [commitIndexesByHash, commits, defaultHistory],
  )
  const menus = useMemo<ChipMenuContext>(
    () => ({
      commitTarget,
      copyText,
      openCommitDiff,
      openPullRequest: mutatePullRequest,
      openRangeDiff,
      openRefDiff,
      openStashDiff,
      openWorktreeGraph,
      openWorkingTree,
      openWorktree: triggerWorktree,
      openWorktreeDiff,
      repoPath: params.path,
      repository,
      selectCommit,
      selectRef,
      selectedRef,
      selection,
      setRequest,
      showMenuSheet: mobile ? (menuSheet?.open ?? null) : null,
      stackParent: findStackParent,
      worktrees,
    }),
    [
      commitTarget,
      copyText,
      findStackParent,
      mutatePullRequest,
      openCommitDiff,
      openRangeDiff,
      openRefDiff,
      openStashDiff,
      openWorktreeGraph,
      openWorkingTree,
      triggerWorktree,
      openWorktreeDiff,
      params.path,
      repository,
      selectCommit,
      selectRef,
      selectedRef,
      selection,
      setRequest,
      menuSheet,
      mobile,
      worktrees,
    ],
  )
  const openSelectionDiff = useCallback(
    (selected: Selection, filePath?: string) => {
      if (selected.kind !== "commits") {
        return openRefDiff(selected.ref)
      }
      return selected.commits.length === 1 ?
          openCommitDiff(selected.tip, filePath)
        : openRangeDiff(selected, filePath)
    },
    [openCommitDiff, openRangeDiff, openRefDiff],
  )

  return (
    <main
      className="relative flex h-full flex-col overflow-hidden bg-background"
      style={
        {
          "--commit-graph-sheet-peek": `${selection ? sheetPeekHeight + scroll.scrollbarHeight : 0}px`,
        } as CSSProperties
      }
    >
      <GraphToolbar
        cleanup={cleanup}
        compact={compact}
        collapseUnmarked={collapseUnmarked}
        config={config}
        fastForward={fastForward}
        fetch={() => fetchMutation.mutate()}
        filters={filters}
        graphOffset={graphOffset}
        hasOlderCommits={hasOlderCommits}
        hasRevealedRuns={hasRevealedRuns}
        isFetching={fetchMutation.isPending}
        isGraphWindowLoading={isGraphWindowLoading}
        menus={menus}
        onActivateSearchHit={activateSearchHit}
        onCollapseUnmarked={collapseUnmarkedCommits}
        onDefaultBranchSaved={async () => {
          await refreshWorktreeStatus("current", undefined, true)
          refreshGraph()
        }}
        onSelectWorktree={(path) => {
          if (path === params.path) return
          api.updateParameters({ ...params, path, selectedCommitHashes: [] })
        }}
        pullRequestCount={pullRequests.size}
        refreshGraph={refreshGraph}
        search={search}
        setAutoFetch={sync.setAutoFetch}
        showGraphWindow={showGraphWindow}
        stashes={stashes}
        syncStatus={sync.status}
        updateConfig={updateConfig}
        updateFilters={updateFilters}
        worktreePath={params.path}
        worktrees={worktrees}
      />
      <GraphFilterStrip
        filters={filters}
        onReset={() => updateFilters(DEFAULT_BRANCH_FILTERS)}
      />
      <div
        aria-label="Commit history. Click a commit to select it. Shift-click, or press Shift+Enter or Shift+Space, to extend the selection through related commits."
        aria-multiselectable
        className={cn(
          "commit-graph-scroll",
          compact && "is-compact",
          rangeDrag && "is-selecting",
          rangeDrag && !selection && "is-unrelated",
        )}
        ref={scrollElement}
        role="grid"
        style={
          {
            "--graph-width": `${graphWidth}px`,
          } as CSSProperties
        }
      >
        {!compact && (
          <div className="commit-graph-header">
            <div
              className="commit-graph-header-content"
              role="row"
              style={{ minWidth: tableWidth }}
            >
              <div
                aria-label="Graph"
                className="commit-graph-header-spacer"
                role="columnheader"
              >
                <div
                  aria-label="Resize Graph column"
                  className={cn(
                    "commit-graph-resize-handle",
                    isResizingGraph && "is-resizing",
                  )}
                  onDoubleClick={() => setGraphWidth(fitGraphWidth(commits))}
                  onMouseDown={(event) => {
                    event.preventDefault()
                    startGraphResize(event)
                  }}
                  onTouchStart={(event) => {
                    event.preventDefault()
                    startGraphResize(event)
                  }}
                  role="separator"
                />
              </div>
              <div
                className="commit-graph-header-columns"
                style={{ gridTemplateColumns: columnTemplate }}
              >
                {table.getFlatHeaders().map((header) => (
                  <div
                    className="commit-graph-header-cell"
                    key={header.id}
                    role="columnheader"
                  >
                    <table.FlexRender header={header} />
                    {header.column.getCanResize() && (
                      <div
                        aria-label={`Resize ${String(header.column.columnDef.header)} column`}
                        className={cn(
                          "commit-graph-resize-handle",
                          header.column.getIsResizing() && "is-resizing",
                        )}
                        onDoubleClick={() => header.column.resetSize()}
                        onMouseDown={(event) => {
                          event.preventDefault()
                          header.getResizeHandler()(event)
                        }}
                        onTouchStart={(event) => {
                          event.preventDefault()
                          header.getResizeHandler()(event)
                        }}
                        role="separator"
                      />
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
        <div
          className="commit-graph-space"
          style={
            {
              "--commit-ref-budget": `${refBudget}px`,
              height: rowVirtualizer.getTotalSize(),
              minWidth: tableWidth,
            } as CSSProperties
          }
        >
          {virtualRows.length > 0 &&
            graphChunks(virtualRows[0].index, virtualRows.at(-1)!.index).map(
              (chunk) => (
                <CommitGraphLanes
                  chunk={chunk}
                  commits={commits}
                  headerHeight={headerHeight}
                  key={chunk}
                  laneWidth={laneWidth}
                  layout={layout}
                  measurements={rowVirtualizer.measurementsCache}
                  pixelRatio={pixelRatio}
                  rows={rows}
                  squashMergeEdges={squashMergeEdges}
                  unpushed={unpushed}
                  unpushedLanes={unpushedLaneMasks}
                  width={graphWidth}
                />
              ),
            )}
          {virtualRows.map((row) => {
            const graphRow = rows?.[row.index]
            const index = graphRow ? graphRow.index : row.index
            const commit = commits[index]
            if (!commit) {
              return null
            }
            const ariaRowIndex = row.index + (compact ? 1 : 2)
            if (graphRow && isRunRow(graphRow)) {
              const collapsed = graphRow.hidden > 0
              const count = collapsed ? graphRow.hidden : graphRow.revealed
              return (
                <div
                  aria-rowindex={ariaRowIndex}
                  className={cn(
                    ROW_CLASS,
                    "cursor-pointer bg-transparent text-left text-muted-foreground hover:text-foreground",
                    row.index % 2 === 1 && ROW_STRIPE_CLASS,
                  )}
                  key={`run-${commit.hash}`}
                  role="row"
                  style={{
                    gridTemplateColumns: rowColumns,
                    height: row.size,
                    transform: `translateY(${row.start - headerHeight}px)`,
                  }}
                >
                  <div className={GRAPH_CELL_CLASS} />
                  <div role="gridcell">
                    <button
                      aria-expanded={!collapsed}
                      className="flex w-full cursor-pointer items-center gap-[6px] border-none border-current bg-none p-0 text-[0.75rem] text-inherit [&_svg]:size-[12px]"
                      onClick={() =>
                        toggleRun(
                          graphRow.revealed === undefined ?
                            [commit.hash]
                          : commits
                              .slice(index, index + graphRow.revealed)
                              .map(({ hash }) => hash),
                          collapsed,
                        )
                      }
                      type="button"
                    >
                      {collapsed ?
                        <ChevronsUpDown />
                      : <ChevronsDownUp />}
                      {`${count} commit${count === 1 ? "" : "s"}`}
                    </button>
                  </div>
                </div>
              )
            }
            const refColor = laneColor(commit.lane)
            const currentCheckout = isCurrentCheckout(commit.refs)
            const selected = selectedHashes.has(commit.hash)
            const touchOpensDetails = compact && (!selection || selected)
            const edges = selectionRowEdges
            const chips = commitChips(commit, chipContext)
            const shown = visibleChipCount(chips, refBudget)
            const overflowChips = chips.slice(shown)
            const overflowSelected = chipsContainSelectedRef(
              overflowChips,
              commit.hash,
              selectedRef,
            )
            const refs = (
              <div className="flex max-w-[var(--commit-ref-budget,100%)] min-w-0 flex-none gap-[3px] overflow-hidden">
                {chips
                  .slice(0, shown)
                  .map((chip) => rowChip(menus, chip, commit.hash))}
                {overflowChips.length > 0 && mobile && (
                  <button
                    aria-haspopup="dialog"
                    aria-label={`Show ${overflowChips.length} more ref${overflowChips.length === 1 ? "" : "s"}`}
                    className={chipClassName("more", {
                      selected: overflowSelected,
                    })}
                    onClick={() =>
                      menuSheet?.open(
                        overflowChips.map((chip) =>
                          chipMenuEntry(
                            menus,
                            chip,
                            commit.hash,
                            listMenuComponents,
                          ),
                        ),
                        refColor,
                      )
                    }
                    onPointerDown={(event) => event.stopPropagation()}
                    type="button"
                  >
                    {`+${overflowChips.length}`}
                  </button>
                )}
                {overflowChips.length > 0 && !mobile && (
                  <DropdownMenu>
                    <Tooltip>
                      <DropdownMenuTrigger asChild>
                        <TooltipTrigger asChild>
                          <button
                            aria-label={`Show ${overflowChips.length} more ref${overflowChips.length === 1 ? "" : "s"}`}
                            className={chipClassName("more", {
                              selected: overflowSelected,
                            })}
                            onPointerDown={(event) => event.stopPropagation()}
                            type="button"
                          >
                            {`+${overflowChips.length}`}
                          </button>
                        </TooltipTrigger>
                      </DropdownMenuTrigger>
                      <TooltipContent>
                        {overflowTooltip(overflowChips)}
                      </TooltipContent>
                    </Tooltip>
                    <DropdownMenuContent
                      align="end"
                      className={DROPDOWN_MENU_MIN_WIDTH}
                      style={
                        {
                          "--commit-ref-color": refColor,
                        } as CSSProperties
                      }
                    >
                      {overflowChips.map((chip) =>
                        chipMenuEntry(
                          menus,
                          chip,
                          commit.hash,
                          dropdownMenuComponents,
                        ),
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            )
            return (
              <ContextMenu key={commit.hash}>
                <ContextMenuTrigger asChild disabled={mobile}>
                  <article
                    aria-keyshortcuts="Enter Space Shift+Enter Shift+Space"
                    aria-rowindex={ariaRowIndex}
                    aria-selected={selected}
                    className={cn(
                      ROW_CLASS,
                      row.index % 2 === 1 && ROW_STRIPE_CLASS,
                      (selected ||
                        chipsContainSelectedRef(
                          chips,
                          commit.hash,
                          selectedRef,
                        )) &&
                        "bg-accent hover:bg-[color-mix(in_oklch,var(--accent)_85%,var(--foreground))] translucent:hover:bg-accent",
                      // An inset shadow leaves a hairline along the row's edge at fractional zoom levels.
                      currentCheckout &&
                        "before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-(--commit-ref-color)",
                    )}
                    onKeyDown={(event) =>
                      selectCommitFromKeyboard(event, index)
                    }
                    onContextMenu={(event) => {
                      const { pointerType } =
                        event.nativeEvent as Partial<PointerEvent>
                      if (mobile) {
                        event.preventDefault()
                        showRowMenuSheet(commit, index)
                      } else if (
                        touchOpensDetails &&
                        pointerType &&
                        pointerType !== "mouse"
                      ) {
                        event.preventDefault()
                      }
                    }}
                    onPointerDown={(event) => {
                      startRangeDrag(event, index)
                      startTouchPress(event, commit, index, touchOpensDetails)
                    }}
                    role="row"
                    style={
                      {
                        "--commit-ref-color": refColor,
                        gridTemplateColumns: rowColumns,
                        height: row.size,
                        transform: `translateY(${row.start - headerHeight}px)`,
                      } as CSSProperties
                    }
                    tabIndex={0}
                  >
                    <div className={GRAPH_CELL_CLASS}>
                      {edges?.top === row.index && (
                        <button
                          aria-label="Adjust the newer end of the selected range"
                          className={cn(SELECTION_HANDLE_CLASS, "-top-px")}
                          onPointerDown={(event) => {
                            event.preventDefault()
                            event.stopPropagation()
                            startRangeDrag(event, index, edges.bottomCommit)
                          }}
                          type="button"
                        />
                      )}
                      {edges?.bottom === row.index && (
                        <button
                          aria-label="Adjust the older end of the selected range"
                          className={cn(SELECTION_HANDLE_CLASS, "-bottom-px")}
                          onPointerDown={(event) => {
                            event.preventDefault()
                            event.stopPropagation()
                            startRangeDrag(event, index, edges.topCommit)
                          }}
                          type="button"
                        />
                      )}
                    </div>
                    <div
                      className="flex flex-col justify-center gap-0.5"
                      role="gridcell"
                    >
                      {chips.length > 0 && (
                        <div className="flex min-w-0 items-center gap-[8px]">
                          {refs}
                          {compact && (
                            <code className="ml-auto shrink-0 text-xs text-muted-foreground">
                              {commit.hash.slice(0, 7)}
                            </code>
                          )}
                        </div>
                      )}
                      <div className="flex min-w-0 items-baseline gap-2">
                        <span
                          className={`min-w-0 flex-1 truncate ${currentCheckout ? "font-bold" : "font-normal"}`}
                        >
                          {commit.subject || "(no subject)"}
                        </span>
                        {compact && chips.length === 0 && (
                          <code className="shrink-0 text-xs text-muted-foreground">
                            {commit.hash.slice(0, 7)}
                          </code>
                        )}
                        {compact && (
                          <time
                            className="shrink-0 text-xs text-muted-foreground"
                            dateTime={commit.date}
                          >
                            {relativeDate(commit.date, "narrow")}
                          </time>
                        )}
                      </div>
                    </div>
                    {!compact && (
                      <>
                        <span
                          className="flex items-center gap-2 text-muted-foreground"
                          role="gridcell"
                        >
                          <Avatar aria-hidden size="sm">
                            {commit.authorGithubId !== null && (
                              <AvatarImage
                                alt=""
                                src={githubAvatarUrl(commit.authorGithubId)}
                              />
                            )}
                            <AvatarFallback>
                              {initials(commit.author)}
                            </AvatarFallback>
                          </Avatar>
                          <span className="truncate">{commit.author}</span>
                        </span>
                        <time
                          className="text-muted-foreground"
                          dateTime={commit.date}
                          role="gridcell"
                        >
                          {relativeDate(commit.date)}
                        </time>
                        <code className="text-muted-foreground" role="gridcell">
                          {commit.hash.slice(0, 8)}
                        </code>
                      </>
                    )}
                  </article>
                </ContextMenuTrigger>
                <ContextMenuContent
                  className={CONTEXT_MENU_MIN_WIDTH}
                  style={{ "--commit-ref-color": refColor } as CSSProperties}
                >
                  <RowContextMenuBody
                    canSelectRange={canSelectRange}
                    chips={chips}
                    commit={commit}
                    index={index}
                    menus={menus}
                    selectRangeTo={selectRangeTo}
                    targetForRow={rowTarget}
                  />
                </ContextMenuContent>
              </ContextMenu>
            )
          })}
        </div>
      </div>
      {checkoutScrollDirection && (
        <Hinted hint={`Scroll ${checkoutScrollDirection} to current checkout`}>
          <Button
            className={`commit-graph-checkout-hint commit-graph-checkout-hint-${checkoutScrollDirection}`}
            onClick={scrollToCurrentCheckout}
            size="xs"
            type="button"
            variant="outline"
          >
            {checkoutScrollDirection === "up" ?
              <ArrowUp />
            : <ArrowDown />}
            Current checkout
          </Button>
        </Hinted>
      )}
      {selection && scroll.height > 0 && (
        <SelectionSheet
          bottomOffset={scroll.scrollbarHeight}
          canSelectCommit={canSelectCommitByHash}
          clearSelection={clearSelection}
          expanded={detailsExpanded}
          isRangeDragging={rangeDrag !== null}
          maxBodyHeight={Math.floor(scroll.height * 0.7)}
          menus={menus}
          narrow={compact}
          onExpandedChange={expandDetails}
          onPeekHeightChange={setSheetPeekHeight}
          openSelectionDiff={openSelectionDiff}
          repoPath={params.path}
          refreshKey={graphVersion}
          selectCommit={selectCommitByHash}
          selection={selection}
          tipCommit={
            selection.kind === "commits" ? null : commitByHash(selection.sha)
          }
        />
      )}
      {commits.length === 0 && isGraphWindowLoading && !error && (
        <p className="commit-graph-status">Loading commits…</p>
      )}
      {error && (
        <p className="commit-graph-error" role="alert">
          {error}
        </p>
      )}
      <BranchCleanupDialog
        cleanOptions={cleanOptions}
        cleanup={cleanup}
        updateConfig={updateConfig}
      />
      <BranchFastForwardDialog fastForward={fastForward} />
      {request && (
        <OperationDialog
          onClose={() => setRequest(null)}
          onCompleted={onOperationCompleted}
          repoPath={params.path}
          request={request}
        />
      )}
    </main>
  )
}
