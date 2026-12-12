import { useStableCallback, VirtualizerContext } from "@pierre/diffs/react"
import { invoke } from "@/lib/ipc"
import {
  type LastUsedPreferencesChange,
  useLastUsedPreferences,
} from "@/lib/last-used-preferences"
import { INDEX_REF, WORKTREE_REF } from "@/lib/repository-constants"
import type { IDockviewPanelProps } from "dockview-react"
import {
  AppWindow,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns2,
  PanelLeft,
  RefreshCw,
  Rows3,
  SlidersHorizontal,
} from "lucide-react"
import {
  type MouseEvent,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"

import { Button } from "@workspace/shadcn/components/button"
import { ButtonGroup } from "@workspace/shadcn/components/button-group"
import { Checkbox } from "@workspace/shadcn/components/checkbox"
import { Textarea } from "@workspace/shadcn/components/textarea"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/shadcn/components/dropdown-menu"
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
import { cn } from "@workspace/shadcn/lib/utils"
import { Hinted } from "@/components/hinted"
import { FoldButtons } from "@/components/view-panel"
import { RepositoryLayoutDraftsContext } from "@/lib/repository-layout-drafts"
import { useTheme } from "@/components/theme-provider"
import { PENDING_OPERATION_LABELS } from "../commit-graph/commit-graph"
import { getWorktreeStatusCache } from "../commit-graph/worktree-status-cache"
import type { OperationResult } from "../commit-graph/commit-operations"
import { FileTree } from "../diff/diff-file-tree"
import { useFileTreeFolds } from "../diff/use-file-tree-folds"
import type { FileTreeSection } from "../diff/diff-file-tree-state"
import { DiffFileRow, DiffWorkerPool } from "../diff/diff-file-row"
import { FileStat } from "../diff/file-stat"
import {
  changedLines,
  fileTree,
  flattenTree,
  isLargeDiff,
  useDiffLoader,
  type FileDiff,
} from "../diff/diff-files"
import { useDiffScroller } from "../diff/diff-scroller"
import {
  fileName,
  initialDiffLayout,
  NARROW_DIFF_PANEL_WIDTH,
  savedDiffFilePath,
  toggledDiffFileTree,
  type ChangedFile,
} from "../diff/diff-panel-state"
import type {
  WorkingTreePanelParams,
  WorkingTreePanelUserPreferences,
} from "@/lib/panel-params"
import {
  amendHeadChanged,
  amendMessage,
  areaLabel,
  canCommit,
  commitLabel,
  filePaths,
  pendingOperationBlocksCommit,
  persistedWorkingTreePanelParams,
  restoredAmendingHead,
  workingTreeDraft,
  workingTreeFileKey,
  workingTreeFiles,
  worktreeDisplayName,
  worktreeName,
  type Area,
  type AmendingHead,
  type WorkingTree,
  type WorkingTreeFile,
  type WorktreeStatus,
} from "./working-tree-state"

const FINGERPRINT_INTERVAL = 2_000
const areaOf = (file: ChangedFile) => (file as WorkingTreeFile).area
const isWorktreeHead = (file: ChangedFile) => areaOf(file) === "unstaged"

type Snapshot = { fingerprint: string; tree: WorkingTree }

// Reading the fingerprint before the tree ensures a later change is detected by the next poll.
async function readSnapshot(path: string): Promise<Snapshot> {
  const fingerprint = await invoke<string>("working_tree_fingerprint", {
    repoPath: path,
  })
  const tree = await invoke<WorkingTree>("working_tree", { repoPath: path })
  return { fingerprint, tree }
}

type Reading = {
  path: string
  snapshot: Snapshot | null
  error: string | null
}

// What was read belongs to the path it was read from, so moving the tab to another worktree shows nothing
// of the old one while the new one is being read.
function useWorkingTree(
  path: string,
  version: number,
  onSnapshot: (snapshot: Snapshot) => void,
) {
  const [reading, setReading] = useState<Reading>({
    path,
    snapshot: null,
    error: null,
  })
  const current = useRef<Snapshot | null>(null)
  const generation = useRef(0)
  const readInFlight = useRef(false)

  const refresh = useCallback(() => {
    const started = ++generation.current
    readInFlight.current = true
    return readSnapshot(path)
      .then((snapshot) => {
        if (generation.current !== started) {
          return
        }
        onSnapshot(snapshot)
        current.current = snapshot
        setReading({ path, snapshot, error: null })
      })
      .catch((message: unknown) => {
        if (generation.current === started) {
          setReading((last) => ({
            path,
            snapshot: last.path === path ? last.snapshot : null,
            error: String(message),
          }))
        }
      })
      .finally(() => {
        if (generation.current === started) {
          readInFlight.current = false
        }
      })
  }, [onSnapshot, path])

  useEffect(() => {
    current.current = null
    void refresh()
  }, [refresh, version])

  // Anything can touch a working tree: an editor, a terminal, an agent. The poll notices, the reload follows.
  useEffect(() => {
    let inFlight = false
    let disposed = false
    const poll = () => {
      if (inFlight || document.hidden) {
        return
      }
      inFlight = true
      invoke<string>("working_tree_fingerprint", { repoPath: path })
        .then((fingerprint) => {
          if (disposed) {
            return
          }
          if (!current.current && !readInFlight.current) {
            void refresh()
          } else if (
            !readInFlight.current &&
            current.current &&
            current.current.fingerprint !== fingerprint
          ) {
            void refresh()
          }
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight = false
        })
    }
    const interval = window.setInterval(poll, FINGERPRINT_INTERVAL)
    window.addEventListener("focus", poll)
    return () => {
      disposed = true
      window.clearInterval(interval)
      window.removeEventListener("focus", poll)
    }
  }, [path, refresh])

  const shown = reading.path === path ? reading : null
  return {
    error: shown?.error ?? null,
    refresh,
    tree: shown?.snapshot?.tree ?? null,
  }
}

function useWorktrees(path: string, enabled: boolean) {
  const [worktrees, setWorktrees] = useState<WorktreeStatus[]>([])
  useEffect(() => {
    if (!enabled) {
      return
    }
    let cancelled = false
    invoke<WorktreeStatus[]>("worktree_status", { repoPath: path })
      .then((list) => !cancelled && setWorktrees(list))
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [enabled, path])
  return worktrees
}

function worktreeDetail(worktree: WorktreeStatus) {
  const changes = worktree.changedFiles + worktree.untrackedFiles
  return [
    worktree.isDetached ? "Detached" : worktreeName(worktree.path),
    changes > 0 && `${changes.toLocaleString()} uncommitted`,
  ]
    .filter(Boolean)
    .join(" · ")
}

function AreaHeader({
  area,
  count,
  disabled,
  onToggle,
}: {
  area: Area
  count: number
  disabled: boolean
  onToggle: () => void
}) {
  const checked = area === "staged" && count > 0
  return (
    <label className="working-tree-area">
      <Checkbox
        aria-label={checked ? "Unstage all files" : "Stage all files"}
        checked={checked}
        disabled={disabled || count === 0}
        onCheckedChange={onToggle}
      />
      <span>{areaLabel(area, count)}</span>
    </label>
  )
}

function CommitForm({
  amend,
  busy,
  draft,
  onAmend,
  onCommit,
  tree,
}: {
  amend: boolean
  busy: boolean
  draft: ReturnType<typeof workingTreeDraft>
  onAmend: (amend: boolean) => void
  onCommit: () => void
  tree: WorkingTree | null
}) {
  const message = useSyncExternalStore(
    draft.subscribe,
    draft.getSnapshot,
    draft.getSnapshot,
  )
  const pending = tree?.pendingOperation
  const commitBlockedByOperation = pendingOperationBlocksCommit(pending)
  return (
    <form
      className="working-tree-commit"
      onSubmit={(event) => {
        event.preventDefault()
        onCommit()
      }}
    >
      <Textarea
        aria-label="Commit message"
        className="max-h-32 overflow-y-auto"
        disabled={busy}
        onChange={(event) => draft.setMessage(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            onCommit()
          }
        }}
        placeholder={
          tree?.branch ? `Commit to ${tree.branch}` : "Commit message"
        }
        rows={3}
        value={message}
      />
      <div className="working-tree-commit-actions">
        <label
          className={cn(
            "working-tree-amend",
            !tree?.headSha && "text-muted-foreground",
          )}
        >
          <Checkbox
            checked={amend}
            disabled={busy || !tree?.headSha}
            onCheckedChange={(checked) => onAmend(checked === true)}
          />
          Amend
        </label>
        <div className="ml-auto flex min-w-0 items-center gap-2">
          {commitBlockedByOperation && pending && (
            <span className="truncate text-xs text-muted-foreground">
              {`Finish ${PENDING_OPERATION_LABELS[pending]} in a terminal before committing here.`}
            </span>
          )}
          <Button
            disabled={busy || !canCommit(tree, message, amend)}
            size="sm"
            type="submit"
          >
            {commitLabel(tree?.staged.length ?? 0, amend)}
          </Button>
        </div>
      </div>
    </form>
  )
}

export function WorkingTreePanel(
  props: IDockviewPanelProps<WorkingTreePanelParams>,
) {
  const [lastUsedPreferences, rememberPreferences] = useLastUsedPreferences()
  if (!lastUsedPreferences) {
    return <section className="diff-panel" />
  }
  return (
    <WorkingTreePanelContent
      {...props}
      lastUsedPreferences={lastUsedPreferences.workingTree}
      rememberPreferences={rememberPreferences}
    />
  )
}

function WorkingTreePanelContent({
  api,
  params,
  lastUsedPreferences,
  rememberPreferences,
}: IDockviewPanelProps<WorkingTreePanelParams> & {
  lastUsedPreferences: WorkingTreePanelUserPreferences
  rememberPreferences: (change: LastUsedPreferencesChange) => void
}) {
  const theme = useTheme()
  const [version, setVersion] = useState(0)
  const [draft] = useState(() => workingTreeDraft(params.message ?? ""))
  const layoutDrafts = useContext(RepositoryLayoutDraftsContext)
  useLayoutEffect(() => {
    if (!layoutDrafts) return
    const unregister = layoutDrafts.register(() => {
      const message = draft.getSnapshot()
      if (api.getParameters<WorkingTreePanelParams>().message !== message) {
        api.updateParameters({ message })
      }
    })
    const unsubscribe = draft.subscribe(layoutDrafts.changed)
    return () => {
      unsubscribe()
      unregister()
    }
  }, [api, draft, layoutDrafts])
  const [amend, setAmend] = useState(
    () => restoredAmendingHead(params) !== null,
  )
  const amendingHead = useRef<AmendingHead | null>(restoredAmendingHead(params))
  const resetAmend = useCallback(
    (headMessage: string | null) => {
      const wasAmending = amendingHead.current !== null
      amendingHead.current = null
      setAmend(false)
      draft.setMessage(
        amendMessage(draft.getSnapshot(), headMessage, false, wasAmending),
      )
    },
    [draft],
  )
  const applySnapshot = useCallback(
    (snapshot: Snapshot) => {
      const cache = getWorktreeStatusCache(params.path)
      if (cache.getDiffSnapshot().currentBranch !== snapshot.tree.branch) {
        void cache.refresh("repository", true)
      }
      if (
        amendingHead.current &&
        amendHeadChanged(amendingHead.current, snapshot.tree)
      ) {
        resetAmend(amendingHead.current.headMessage)
      }
    },
    [params.path, resetAmend],
  )
  const { error, refresh, tree } = useWorkingTree(
    params.path,
    version,
    applySnapshot,
  )
  const [userPreferences, setUserPreferences] =
    useState<WorkingTreePanelUserPreferences>(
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
  const [isSidebarOpen, setIsSidebarOpen] = useState(
    userPreferences.fileTreeOpen ?? true,
  )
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
  const [busy, setBusy] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [isNarrow, setIsNarrow] = useState(false)
  const [isDrawerLayout, setIsDrawerLayout] = useState(false)
  const [panel, setPanel] = useState<HTMLElement | null>(null)
  const [toolbarElement, setToolbarElement] = useState<HTMLDivElement | null>(
    null,
  )
  const initializedLayout = useRef(false)
  const userPreferencesRef = useRef(userPreferences)
  const pendingRestoredFilePath = useRef(params.selectedFilePath ?? null)
  const worktrees = useWorktrees(params.path, pickerOpen)

  const allFiles = useMemo(() => workingTreeFiles(tree), [tree])
  const stagedTree = useMemo(
    () => fileTree(allFiles.filter((file) => file.area === "staged")),
    [allFiles],
  )
  const unstagedTree = useMemo(
    () => fileTree(allFiles.filter((file) => file.area === "unstaged")),
    [allFiles],
  )
  const files = useMemo(
    () => [...flattenTree(stagedTree), ...flattenTree(unstagedTree)],
    [stagedTree, unstagedTree],
  )
  const total = useMemo(() => changedLines(allFiles), [allFiles])
  const keyOf = useCallback(
    (file: ChangedFile) => workingTreeFileKey(file as WorkingTreeFile),
    [],
  )

  // Each snapshot rereads its files; cards keep their diff until the reread lands.
  const loadDiff = useMemo(
    () =>
      tree &&
      ((file: ChangedFile) =>
        invoke<FileDiff>("diff_file", {
          repoPath: params.path,
          baseSha: areaOf(file) === "staged" ? "HEAD" : INDEX_REF,
          headSha: isWorktreeHead(file) ? WORKTREE_REF : INDEX_REF,
          oldPath: file.oldPath,
          newPath: file.newPath,
          isBinary: file.isBinary,
        })),
    [params.path, tree],
  )
  const { entries, isOutdated, request } = useDiffLoader(
    keyOf,
    loadDiff,
    params.path,
    allFiles,
    false,
    isWorktreeHead,
  )
  const isFolded = useCallback(
    (file: ChangedFile) => handFolds.get(keyOf(file)) ?? false,
    [handFolds, keyOf],
  )
  const shouldLoad = useCallback(
    (file: ChangedFile) =>
      !isFolded(file) && (!isLargeDiff(file) || expanded.has(keyOf(file))),
    [expanded, isFolded, keyOf],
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
    keyOf,
    panel: api,
    request,
    resetKey: params.path,
    shouldLoad,
    split: mode === "split",
    wrap,
  })

  useEffect(() => {
    api.updateParameters(
      persistedWorkingTreePanelParams(
        { name: params.name, path: params.path },
        selectedFilePath,
        userPreferences,
        draft.getSnapshot(),
        amend,
        amendingHead.current,
      ),
    )
  }, [
    api,
    params.name,
    params.path,
    selectedFilePath,
    userPreferences,
    draft,
    amend,
  ])

  // A drawer laid over the diff is transient, while side-by-side columns honor an explicit preference.
  useLayoutEffect(() => {
    if (!panel || !toolbarElement) {
      return
    }
    let narrow: boolean | null = null
    const layOut = () => {
      const width = panel.getBoundingClientRect().width
      const mainWidth = toolbarElement.getBoundingClientRect().width
      if (width === 0 || mainWidth === 0) {
        return
      }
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
    observer.observe(panel)
    observer.observe(toolbarElement)
    return () => observer.disconnect()
  }, [panel, toolbarElement])

  useEffect(() => {
    const restore = () => {
      const path = pendingRestoredFilePath.current
      if (!api.isVisible || !tree || path === null) {
        return
      }
      const file = files.find((candidate) => fileName(candidate) === path)
      if (!file || file === files[0]) {
        pendingRestoredFilePath.current = null
        setSelectedFilePath(null)
        return
      }
      scrollToFile(file, () => {
        if (api.isVisible) {
          pendingRestoredFilePath.current = null
        }
      })
    }
    restore()
    const visibility = api.onDidVisibilityChange(restore)
    return () => visibility.dispose()
  }, [api, files, scrollToFile, tree])

  useEffect(() => {
    if (api.isVisible) {
      const pendingPath = pendingRestoredFilePath.current
      setSelectedFilePath((savedPath) =>
        savedDiffFilePath(files, activeKey, pendingPath, savedPath, keyOf),
      )
    }
  }, [activeKey, api, files, keyOf])

  function setPreferredMode(mode: "split" | "unified") {
    const next = { ...userPreferencesRef.current, mode }
    userPreferencesRef.current = next
    setUserPreferences(next)
    rememberPreferences({ workingTree: { mode } })
    holdPlace()
    setMode(mode)
  }

  function setPreferredWrap(wrap: boolean) {
    const next = { ...userPreferencesRef.current, wrap }
    userPreferencesRef.current = next
    setUserPreferences(next)
    rememberPreferences({ workingTree: { wrap } })
    holdPlace()
    setWrap(wrap)
  }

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
      rememberPreferences({ workingTree: { fileTreeOpen: next.fileTreeOpen } })
    }
    setIsSidebarOpen(next.fileTreeOpen)
  }

  const expandAll = useStableCallback((file: ChangedFile) =>
    setAllExpanded((current) => new Set(current).add(keyOf(file))),
  )

  const collapseUnchanged = useStableCallback((file: ChangedFile) => {
    const key = keyOf(file)
    anchorAt(key)
    const next = new Set(allExpanded)
    next.delete(key)
    setAllExpanded(next)
    setViewGenerations((current) =>
      new Map(current).set(key, (current.get(key) ?? 0) + 1),
    )
  })

  const toggleCollapsed = useStableCallback((file: ChangedFile) => {
    const key = keyOf(file)
    const next = new Map(handFolds)
    next.set(key, !isFolded(file))
    anchorAt(key)
    setHandFolds(next)
  })

  const expandFile = useStableCallback((file: ChangedFile) =>
    setExpanded((current) => new Set(current).add(keyOf(file))),
  )

  function collapseAll(collapse: boolean) {
    anchorAt(activeKey)
    setHandFolds(new Map(files.map((file) => [keyOf(file), collapse])))
  }

  const selectFile = useCallback(
    (file: ChangedFile) => {
      pendingRestoredFilePath.current = null
      scrollToFile(file)
      setSelectedFilePath(
        savedDiffFilePath(files, keyOf(file), null, null, keyOf),
      )
      if (isDrawerLayout) {
        setIsSidebarOpen(false)
      }
    },
    [files, isDrawerLayout, keyOf, scrollToFile],
  )

  function report(title: string) {
    return (reason: unknown) => {
      toast.error(title, { description: String(reason) })
    }
  }

  const move = useStableCallback((files: ChangedFile[], to: Area) => {
    if (files.length === 0 || busy) {
      return
    }
    setBusy(true)
    invoke<void>(to === "staged" ? "stage_files" : "unstage_files", {
      repoPath: params.path,
      paths: filePaths(files),
    })
      .catch(
        report(to === "staged" ? "Could not stage." : "Could not unstage."),
      )
      .then(refresh)
      .finally(() => setBusy(false))
  })

  const toggleStaged = useStableCallback((file: ChangedFile) =>
    move([file], areaOf(file) === "staged" ? "unstaged" : "staged"),
  )
  const rowActions = useMemo(
    () => ({
      onCollapseUnchanged: collapseUnchanged,
      onExpand: expandFile,
      onExpandAll: expandAll,
      onToggleCollapsed: toggleCollapsed,
      onToggleMark: toggleStaged,
    }),
    [collapseUnchanged, expandAll, expandFile, toggleCollapsed, toggleStaged],
  )

  function commit() {
    const message = draft.getSnapshot()
    if (!canCommit(tree, message, amend) || busy) {
      return
    }
    setBusy(true)
    invoke<OperationResult>("commit_changes", {
      repoPath: params.path,
      message,
      amend,
      headSha: tree?.headSha,
      branch: tree?.branch,
      indexFingerprint: tree?.indexFingerprint,
    })
      .then((result) => {
        if (result.outcome === "failed") {
          toast.error("Could not commit.", { description: result.message })
          return
        }
        toast(result.summary)
        draft.setMessage("")
        resetAmend(tree?.headMessage ?? null)
      })
      .catch(report("Could not commit."))
      .then(refresh)
      .finally(() => setBusy(false))
  }

  function setAmending(next: boolean) {
    if (!next) {
      resetAmend(tree?.headMessage ?? null)
      return
    }
    amendingHead.current = {
      branch: tree?.branch ?? null,
      headSha: tree?.headSha ?? null,
      headMessage: tree?.headMessage ?? null,
    }
    setAmend(next)
    draft.setMessage(
      amendMessage(draft.getSnapshot(), tree?.headMessage ?? null, next, amend),
    )
  }

  // The tab follows the worktree it shows, in its parameters and in its name.
  function selectWorktree(worktree: WorktreeStatus) {
    setPickerOpen(false)
    if (worktree.path === params.path) {
      return
    }
    pendingRestoredFilePath.current = null
    setSelectedFilePath(null)
    setHandFolds(new Map())
    setAllExpanded(new Set())
    setExpanded(new Set())
    resetAmend(tree?.headMessage ?? null)
    api.updateParameters({
      ...params,
      path: worktree.path,
      selectedFilePath: null,
    })
    api.setTitle(worktreeDisplayName(worktree))
  }

  const stagedCount = tree?.staged.length ?? 0
  const unstagedCount = tree?.unstaged.length ?? 0
  const isSplit = mode === "split"
  const pending = tree?.pendingOperation
  const stageCheckbox = (file: ChangedFile) => (
    <Checkbox
      aria-label={areaOf(file) === "staged" ? "Unstage" : "Stage"}
      checked={areaOf(file) === "staged"}
      disabled={busy}
      onCheckedChange={() => toggleStaged(file)}
    />
  )

  const fileSections = useMemo(() => {
    const sections: FileTreeSection[] = []
    if (tree && tree.conflicted.length > 0) {
      sections.push(
        {
          key: "conflicts",
          content: (
            <p className="working-tree-area">
              Conflicts ({tree.conflicted.length.toLocaleString()})
            </p>
          ),
        },
        ...tree.conflicted.map((path) => ({
          key: `conflict:${path}`,
          content: <p className="working-tree-conflict">{path}</p>,
        })),
        {
          key: "conflicts-hint",
          content: (
            <p className="working-tree-hint">
              Resolve these in an editor, then run <code>git add</code> on them
              in a terminal to mark them resolved.
            </p>
          ),
        },
      )
    }
    for (const { area, count, files, to } of [
      { area: "staged", count: stagedCount, files: stagedTree, to: "unstaged" },
      {
        area: "unstaged",
        count: unstagedCount,
        files: unstagedTree,
        to: "staged",
      },
    ] as const) {
      sections.push(
        {
          key: area,
          content: (
            <AreaHeader
              area={area}
              count={count}
              disabled={busy}
              onToggle={() =>
                move(
                  allFiles.filter((file) => file.area === area),
                  to,
                )
              }
            />
          ),
          tabbable: !busy && count > 0,
        },
        { key: area, files },
      )
    }
    return sections
  }, [
    allFiles,
    busy,
    move,
    stagedCount,
    stagedTree,
    tree,
    unstagedCount,
    unstagedTree,
  ])
  const folderFolds = useFileTreeFolds(fileSections)

  const emptyNotice = tree && files.length === 0 && (
    <p className="diff-empty">
      {tree.conflicted.length > 0 ? "Only conflicts are left" : "No changes"}
    </p>
  )

  const fileTreeToggle = (
    <Hinted hint={isSidebarOpen ? "Hide changed files" : "Show changed files"}>
      <Button
        aria-expanded={isSidebarOpen}
        aria-label="Toggle changed files"
        onClick={toggleFileTree}
        ref={fileTreeToggleRef}
        size="icon-sm"
        type="button"
        variant="outline"
      >
        <PanelLeft />
      </Button>
    </Hinted>
  )
  const sidebar = (
    <nav aria-label="Working tree" className="diff-file-list">
      <header className="diff-file-total">
        {!isDrawerLayout && fileTreeToggle}
        <span className="min-w-0 flex-1 truncate">
          {allFiles.length === 1 ?
            "1 file"
          : `${allFiles.length.toLocaleString()} files`}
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
        <FileStat additions={total.additions} deletions={total.deletions} />
      </header>
      <FileTree
        activeKey={activeKey}
        api={api}
        keyOf={keyOf}
        leading={stageCheckbox}
        onSelect={selectFile}
        folds={folderFolds}
        sections={fileSections}
      >
        {emptyNotice}
      </FileTree>
      <CommitForm
        amend={amend}
        busy={busy}
        draft={draft}
        onAmend={setAmending}
        onCommit={commit}
        tree={tree}
      />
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
              <p className="diff-empty text-destructive">{error}</p>
            </div>
          )}
          {!tree && !error && (
            <p className="diff-empty">Reading working tree…</p>
          )}
          {!error && emptyNotice}
          {items.map(({ file, index, last, sizeKey, top }) => {
            const key = keyOf(file)
            return (
              <DiffFileRow
                actions={rowActions}
                allExpanded={allExpanded.has(key)}
                collapsed={isFolded(file)}
                dimmed={false}
                entry={entries[key]}
                expanded={expanded.has(key)}
                file={file}
                fileKey={key}
                expansions={expansions}
                index={index}
                key={key}
                last={last}
                markDisabled={busy || (isOutdated(file) && shouldLoad(file))}
                markLabel="Staged"
                marked={areaOf(file) === "staged"}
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

  const toolbar = (
    <div className="diff-toolbar" ref={setToolbarElement}>
      {(isDrawerLayout || !isSidebarOpen) && fileTreeToggle}
      <DropdownMenu onOpenChange={setPickerOpen} open={pickerOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            className={
              isNarrow ?
                "min-w-0 flex-1 justify-between"
              : "w-60 justify-between"
            }
            size="sm"
            type="button"
            variant="outline"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <AppWindow className="shrink-0 text-muted-foreground" />
              <span className="truncate">
                {worktreeDisplayName({
                  branch: tree?.branch,
                  path: params.path,
                })}
              </span>
              {tree && (
                <span className="truncate text-xs text-muted-foreground">
                  {tree.branch ? worktreeName(params.path) : "Detached"}
                </span>
              )}
            </span>
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-72">
          <DropdownMenuLabel>Worktrees</DropdownMenuLabel>
          {worktrees.map((worktree) => (
            <DropdownMenuItem
              className={cn(worktree.path === params.path && "bg-muted")}
              key={worktree.path}
              onSelect={() => selectWorktree(worktree)}
            >
              <AppWindow />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">
                  {worktreeDisplayName(worktree)}
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {worktreeDetail(worktree)}
                </span>
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {pending && (
        <span className="truncate text-xs text-muted-foreground">
          {`Currently ${PENDING_OPERATION_LABELS[pending]}`}
        </span>
      )}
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
        <DropdownMenu>
          <Tooltip>
            <DropdownMenuTrigger asChild>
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
            </DropdownMenuTrigger>
            <TooltipContent>Choose how the diff is laid out</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end">
            {isNarrow && (
              <>
                <DropdownMenuLabel>Layout</DropdownMenuLabel>
                <DropdownMenuCheckboxItem
                  checked={isSplit}
                  onCheckedChange={() => setPreferredMode("split")}
                  onSelect={(event) => event.preventDefault()}
                >
                  <Columns2 />
                  Split
                </DropdownMenuCheckboxItem>
                <DropdownMenuCheckboxItem
                  checked={!isSplit}
                  onCheckedChange={() => setPreferredMode("unified")}
                  onSelect={(event) => event.preventDefault()}
                >
                  <Rows3 />
                  Unified
                </DropdownMenuCheckboxItem>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuCheckboxItem
              checked={wrap}
              onCheckedChange={(checked) => setPreferredWrap(checked === true)}
              onSelect={(event) => event.preventDefault()}
            >
              Wrap long lines
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={files.length === 0}
              onSelect={() => collapseAll(true)}
            >
              <ChevronsDownUp />
              Collapse all files
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={files.length === 0}
              onSelect={() => collapseAll(false)}
            >
              <ChevronsUpDown />
              Expand all files
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Hinted hint="Reread the working tree">
          <Button
            aria-label="Refresh the working tree"
            onClick={() => setVersion((current) => current + 1)}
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
      {isSidebarOpen && (
        <div
          className="diff-drawer-backdrop"
          onClick={() => setIsSidebarOpen(false)}
        />
      )}
      {isSidebarOpen && <div className="diff-drawer">{sidebar}</div>}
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
            {isSidebarOpen && (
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
