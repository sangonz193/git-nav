import type { JsonValue } from "@workspace/ipc/generated/serde_json/JsonValue"
import type { OpenedRepository } from "@workspace/ipc/generated/OpenedRepository"
import { useMutation } from "@tanstack/react-query"
import {
  DockviewReact,
  type DockviewApi,
  type IDockviewHeaderActionsProps,
  type IDockviewPanel,
  type IDockviewPanelHeaderProps,
  type IWatermarkPanelProps,
} from "dockview-react"
import { FileDiff, FilePen, GitGraph, Plus, RotateCcw, X } from "lucide-react"
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react"
import { flushSync } from "react-dom"

import { Button } from "@workspace/shadcn/components/button"
import { useIsMobile } from "@workspace/shadcn/hooks/use-mobile"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@workspace/shadcn/components/context-menu"
import { toast } from "sonner"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/shadcn/components/dropdown-menu"
import { usesNativeMenu } from "../app-menu/app-menu-shortcuts"
import { ShowSidebarControls } from "../workspace/sidebar-toggle"
import { EmptyTile } from "../workspace/empty-tile"
import { CommitGraphPanel } from "../commit-graph/commit-graph-panel"
import {
  RepositorySyncContext,
  useRepositoryWatch,
  WatchedProjectContext,
} from "../commit-graph/use-repository-sync"
import { getWorktreeStatusCache } from "../commit-graph/worktree-status-cache"
import { DiffPanel } from "../diff/diff-panel"
import { WorkingTreePanel } from "../working-tree/working-tree-panel"
import { closedTabHistory, reopenedPanel } from "../../lib/closed-tabs"
import { compactLayout } from "../../lib/compact-layout"
import { dependsOnWorktree } from "../diff/diff-title"
import { panelId } from "../../lib/panel-id"
import {
  emptyGroupsToDrop,
  tabsToClose,
  type TabCloseScope,
} from "../../lib/tab-closing"
import { useTabShortcuts } from "../../lib/tab-shortcuts"
import type { CommandArgs } from "@workspace/ipc/commands"
import { invoke, isDesktop } from "../../lib/ipc"
import {
  listenForRepositoryLayoutPageHide,
  repositoryLayoutRestoreController,
  repositoryLayoutSaveScheduler,
  REPOSITORY_LAYOUT_VERSION,
  restoreRepositoryLayout,
  saveProjectLayout,
  unresolvablePanelIds,
  usableRepositoryLayout,
} from "../../lib/repository-layout"
import {
  repositoryLayoutDrafts,
  RepositoryLayoutDraftsContext,
} from "../../lib/repository-layout-drafts"
import { settingsClientId } from "../../lib/settings"
import {
  newTabParams,
  type DiffPanelParams,
  type RepositoryPanelParams,
} from "../../lib/panel-params"
import {
  worktreeDisplayName,
  worktreeTooltip,
} from "../working-tree/working-tree-state"
import { PhoneTabStrip } from "./phone-tab-strip"
import { fallbackGraphParams, worktreeGraphPanelId } from "./worktree-graph-tab"
import { CONTEXT_MENU_MIN_WIDTH } from "@/lib/menu-width"

// The icon names the panel, not what it is pointed at, which the selectors and the title already say.
// It leaves the title free to be only the thing itself: a comparison, a worktree or a stash.
function panelTab(
  Icon: ComponentType<{ className?: string }>,
  Hint?: ComponentType<IDockviewPanelHeaderProps>,
) {
  return function PanelTab(props: IDockviewPanelHeaderProps) {
    return (
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div className="flex h-full w-full min-w-0 items-center gap-1.5">
            <Icon className="pointer-events-none size-3.5 shrink-0" />
            <PanelTabLabel api={props.api} hint={Hint && <Hint {...props} />} />
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className={CONTEXT_MENU_MIN_WIDTH}>
          <TabMenuItems api={props.api} />
        </ContextMenuContent>
      </ContextMenu>
    )
  }
}

function usePanelTitle(api: IDockviewPanelHeaderProps["api"]) {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const disposable = api.onDidTitleChange(onChange)
      return () => disposable.dispose()
    },
    [api],
  )
  return useSyncExternalStore(subscribe, () => api.title)
}

// Dockview's default tab, with room between the title and the close action that it does not leave.
function PanelTabLabel({
  api,
  hint,
}: {
  api: IDockviewPanelHeaderProps["api"]
  hint: ReactNode
}) {
  const title = usePanelTitle(api)
  const middlePressed = useRef(false)
  return (
    <div
      className="dv-default-tab"
      onPointerDown={(event) => {
        middlePressed.current = event.button === 1
      }}
      onPointerLeave={() => {
        middlePressed.current = false
      }}
      onPointerUp={(event) => {
        if (middlePressed.current && event.button === 1) {
          event.preventDefault()
          api.close()
        }
        middlePressed.current = false
      }}
    >
      <span className="dv-default-tab-content">{title}</span>
      {hint}
      <button
        aria-label="Close tab"
        className="dv-default-tab-action"
        onClick={(event) => {
          event.preventDefault()
          api.close()
        }}
        onPointerDown={(event) => event.preventDefault()}
        type="button"
      >
        <svg
          aria-hidden
          className="dv-svg"
          height="11"
          viewBox="0 0 28 28"
          width="11"
        >
          <path d="M2.1 27.3L0 25.2L11.55 13.65L0 2.1L2.1 0L13.65 11.55L25.2 0L27.3 2.1L15.75 13.65L27.3 25.2L25.2 27.3L13.65 15.75L2.1 27.3Z" />
        </svg>
      </button>
    </div>
  )
}

// The menu reads the group when it opens: siblings come and go without this tab rendering again.
function TabMenuItems({ api }: { api: IDockviewPanelHeaderProps["api"] }) {
  const panels = api.group.panels
  const closeScope = (scope: TabCloseScope) => {
    for (const panel of tabsToClose(panels, api.id, scope)) {
      panel.api.close()
    }
  }
  const disabled = (scope: TabCloseScope) =>
    tabsToClose(panels, api.id, scope).length === 0
  return (
    <>
      <ContextMenuItem onSelect={() => api.close()}>
        <X />
        Close
      </ContextMenuItem>
      <ContextMenuItem
        disabled={disabled("others")}
        onSelect={() => closeScope("others")}
      >
        Close Others
      </ContextMenuItem>
      <ContextMenuItem
        disabled={disabled("left")}
        onSelect={() => closeScope("left")}
      >
        Close Tabs to the Left
      </ContextMenuItem>
      <ContextMenuItem
        disabled={disabled("right")}
        onSelect={() => closeScope("right")}
      >
        Close Tabs to the Right
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => closeScope("all")}>
        Close All
      </ContextMenuItem>
    </>
  )
}

function WorktreeHint({
  path,
  hideForHome = false,
}: {
  path: string
  hideForHome?: boolean
}) {
  const cache = getWorktreeStatusCache(path)
  const { projectHomePath } = useSyncExternalStore(
    cache.subscribe,
    cache.getSnapshot,
    cache.getSnapshot,
  )
  if (hideForHome && (projectHomePath === null || projectHomePath === path)) {
    return null
  }
  const worktree = { path, branch: cache.getDiffSnapshot().currentBranch }
  return (
    <span
      className="shrink-0 text-muted-foreground"
      title={worktreeTooltip(worktree)}
    >
      {worktreeDisplayName(worktree)}
    </span>
  )
}

function DiffTabHint({ params }: IDockviewPanelHeaderProps) {
  const { baseRef, headRef, path } = params as DiffPanelParams
  return dependsOnWorktree({ base: baseRef, head: headRef }) ?
      <WorktreeHint path={path} />
    : null
}

function GraphTabHint({ params }: IDockviewPanelHeaderProps) {
  const { path } = params as RepositoryPanelParams
  return <WorktreeHint path={path} hideForHome />
}

const tabIcons = { diff: FileDiff, graph: GitGraph, "working-tree": FilePen }
const WorkingTreeTabLabel = panelTab(tabIcons["working-tree"])

function WorkingTreeTab(props: IDockviewPanelHeaderProps) {
  const { path } = props.params as RepositoryPanelParams
  const cache = getWorktreeStatusCache(path)
  const { currentBranch } = useSyncExternalStore(
    cache.subscribe,
    cache.getDiffSnapshot,
  )
  useEffect(() => {
    if (props.api.isVisible) void cache.refresh("repository")
  }, [cache, props.api])
  useEffect(() => {
    const title = worktreeDisplayName({ path, branch: currentBranch })
    if (currentBranch !== undefined && props.api.title !== title) {
      props.api.setTitle(title)
    }
  }, [currentBranch, path, props.api])
  return <WorkingTreeTabLabel {...props} />
}

const repositoryTabs = {
  diff: panelTab(tabIcons.diff, DiffTabHint),
  graph: panelTab(tabIcons.graph, GraphTabHint),
  "working-tree": WorkingTreeTab,
}

function tabComponent({ api }: IDockviewPanel) {
  return (api.tabComponent ?? api.component) as keyof typeof repositoryTabs
}

function renderPhoneTabPreview(panel: IDockviewPanel) {
  const Icon = tabIcons[tabComponent(panel)]
  return (
    <>
      <Icon className="size-3.5 shrink-0" />
      <span className="truncate">{panel.title}</span>
    </>
  )
}

function RepositoryPhoneTab({
  panel,
  containerApi,
}: {
  panel: IDockviewPanel
  containerApi: DockviewApi
}) {
  const { api } = panel
  const subscribe = useCallback(
    (onChange: () => void) => {
      const subscription = api.onDidParametersChange(onChange)
      return () => subscription.dispose()
    },
    [api],
  )
  const params = useSyncExternalStore(subscribe, () => panel.params)
  const Tab = repositoryTabs[tabComponent(panel)]
  return (
    <Tab
      api={api}
      containerApi={containerApi}
      params={params ?? {}}
      tabLocation="header"
    />
  )
}

const RepositoryContext = createContext<RepositoryPanelParams | null>(null)
// The header and the watermark are rendered by dockview, so the actions they offer reach them the same
// way their parameters do.
const ReopenTabContext = createContext<(() => void) | undefined>(undefined)
const LayoutRestorePendingContext = createContext(true)

function addGraphPanel(
  containerApi:
    | IWatermarkPanelProps["containerApi"]
    | IDockviewHeaderActionsProps["containerApi"],
  params: RepositoryPanelParams,
  referencePanel?: IDockviewHeaderActionsProps["activePanel"],
) {
  containerApi.addPanel({
    component: "graph",
    id: panelId("graph"),
    params,
    ...(referencePanel ?
      { position: { direction: "within" as const, referencePanel } }
    : {}),
    tabComponent: "graph",
    title: "Graph",
  })
}

function showWorktreeGraph(
  api: DockviewApi,
  params: RepositoryPanelParams,
  worktree: string,
) {
  const graphs = api.panels
    .filter((panel) => panel.api.component === "graph")
    .map((panel) => ({
      id: panel.id,
      path: (panel.params as RepositoryPanelParams).path,
    }))
  const panelId = worktreeGraphPanelId(graphs, worktree, api.activePanel?.id)
  if (panelId) {
    api.getPanel(panelId)?.api.setActive()
  } else {
    addGraphPanel(api, { name: params.name, path: worktree }, api.activePanel)
  }
}

function addDiffPanel(
  containerApi: IDockviewHeaderActionsProps["containerApi"],
  params: RepositoryPanelParams,
  referencePanel: IDockviewHeaderActionsProps["activePanel"],
) {
  containerApi.addPanel({
    component: "diff",
    id: panelId("diff"),
    params: { ...params, baseRef: "HEAD~1", headRef: "HEAD" },
    position: { direction: "within", referencePanel },
    tabComponent: "diff",
    title: "HEAD~1..HEAD",
  })
}

function addWorkingTreePanel(
  containerApi: IDockviewHeaderActionsProps["containerApi"],
  params: RepositoryPanelParams,
  referencePanel: IDockviewHeaderActionsProps["activePanel"],
) {
  containerApi.addPanel({
    component: "working-tree",
    id: panelId("working-tree"),
    params,
    position: { direction: "within", referencePanel },
    tabComponent: "working-tree",
    title: worktreeDisplayName({
      path: params.path,
      branch: getWorktreeStatusCache(params.path).getDiffSnapshot()
        .currentBranch,
    }),
  })
}

function reopenTabShortcut() {
  return isDesktop && usesNativeMenu(navigator.userAgent) ? "⇧⌘T" : (
      "Ctrl+Shift+T"
    )
}

function NewTabAction({
  activePanel,
  containerApi,
}: Pick<IDockviewHeaderActionsProps, "activePanel" | "containerApi">) {
  const repository = useContext(RepositoryContext)
  const reopenTab = useContext(ReopenTabContext)
  if (!repository) {
    return null
  }
  // A tab can move to another worktree without this header rendering again.
  const params = () =>
    newTabParams(
      repository,
      activePanel?.params as
        DiffPanelParams | RepositoryPanelParams | undefined,
    )

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label="New tab"
          className="text-muted-foreground"
          size="icon-sm"
          variant="ghost"
        >
          <Plus className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          onSelect={() => addGraphPanel(containerApi, params(), activePanel)}
        >
          <GitGraph />
          Graph
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => addDiffPanel(containerApi, params(), activePanel)}
        >
          <FileDiff />
          Diff
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() =>
            addWorkingTreePanel(containerApi, params(), activePanel)
          }
        >
          <FilePen />
          Working tree
        </DropdownMenuItem>
        {reopenTab && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={reopenTab}>
              <RotateCcw />
              Reopen Closed Tab
              {isDesktop && (
                <span className="ml-auto pl-6 text-xs tracking-widest text-muted-foreground">
                  {reopenTabShortcut()}
                </span>
              )}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function topLeftGroupId(
  containerApi: IDockviewHeaderActionsProps["containerApi"],
) {
  const corner = containerApi.groups
    .filter((group) => group.api.location.type === "grid")
    .map((group) => ({ group, rect: group.element.getBoundingClientRect() }))
    .sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left)[0]
  return corner?.group.id
}

function RepositoryPrefixHeaderActions({
  containerApi,
  group,
}: IDockviewHeaderActionsProps) {
  const [inCorner, setInCorner] = useState(false)
  useLayoutEffect(() => {
    const update = () => setInCorner(topLeftGroupId(containerApi) === group.id)
    update()
    const subscription = containerApi.onDidLayoutChange(update)
    return () => subscription.dispose()
  }, [containerApi, group])
  return inCorner ? <ShowSidebarControls className="mr-1" /> : null
}

function RepositoryHeaderActions(props: IDockviewHeaderActionsProps) {
  return (
    <div className="flex items-center gap-0.5">
      <NewTabAction {...props} />
    </div>
  )
}

function EmptyRepository({ containerApi }: IWatermarkPanelProps) {
  const params = useContext(RepositoryContext)
  const reopenTab = useContext(ReopenTabContext)
  const restorePending = useContext(LayoutRestorePendingContext)
  if (!params || restorePending) {
    return <EmptyTile />
  }

  return (
    <EmptyTile>
      <div className="flex items-center gap-1">
        <Button onClick={() => addGraphPanel(containerApi, params)}>
          <Plus />
          New tab
        </Button>
        {reopenTab && (
          <Button onClick={reopenTab} variant="ghost">
            <RotateCcw />
            Reopen closed tab
          </Button>
        )}
      </div>
    </EmptyTile>
  )
}

const repositoryPanels = {
  diff: DiffPanel,
  graph: CommitGraphPanel,
  "working-tree": WorkingTreePanel,
}

const repositoryDockviewTheme = {
  name: "git-nav",
  className: "git-nav-dockview-theme",
  dndOverlayBorder: "2px solid var(--primary)",
  dndOverlayMounting: "absolute" as const,
  dndPanelOverlay: "group" as const,
  dndTabIndicator: "line" as const,
  tabGroupIndicator: "none" as const,
}

const phoneTabStripQuery = "(width < 768px) and (pointer: coarse)"

function subscribeToPhoneTabStrip(onChange: () => void) {
  const query = window.matchMedia(phoneTabStripQuery)
  query.addEventListener("change", onChange)
  return () => query.removeEventListener("change", onChange)
}

function usesPhoneTabStrip() {
  return window.matchMedia(phoneTabStripQuery).matches
}

function repositoryParamsAt(path: string) {
  return {
    name: path.split("/").filter(Boolean).at(-1) ?? path,
    path,
  }
}

export const RepositoryView = memo(function RepositoryView({
  openedRepository,
  project,
  onCloseRepository,
  onOpenedRepositoryShown,
  registerLayoutFlush,
}: {
  openedRepository: OpenedRepository | null
  project: string
  onCloseRepository: () => void
  onOpenedRepositoryShown: () => void
  registerLayoutFlush: (flush: () => Promise<void>) => () => void
}) {
  const { mutateAsync: saveLayout } = useMutation({
    mutationFn: (args: CommandArgs<"save_project_layout">) =>
      saveProjectLayout(args),
  })
  const [repositoryPath, setRepositoryPath] = useState<string | null>(null)
  const [layoutDrafts] = useState(repositoryLayoutDrafts)
  const [compact] = useState(compactLayout)
  const isMobile = useIsMobile()
  const phone = useSyncExternalStore(
    subscribeToPhoneTabStrip,
    usesPhoneTabStrip,
    () => false,
  )
  const [dockview, setDockview] = useState<DockviewApi | null>(null)
  const [watch, setWatch] = useState<"graph" | "files" | null>(null)
  const { sync, watchedProject } = useRepositoryWatch(
    project,
    watch ? repositoryPath : null,
    watch === "graph",
    setRepositoryPath,
  )
  const container = useRef<HTMLDivElement | null>(null)
  const closedTabs = useRef<ReturnType<typeof closedTabHistory> | null>(null)
  const [canReopenTab, setCanReopenTab] = useState(false)
  const [restorePending, setRestorePending] = useState(true)
  const params = useMemo(
    () => (repositoryPath === null ? null : repositoryParamsAt(repositoryPath)),
    [repositoryPath],
  )

  useEffect(() => {
    const element = container.current
    if (!element || !dockview) return
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width)
      const height = Math.round(entry.contentRect.height)
      // A container that is not displayed measures zero, which is no size to lay tabs out in.
      if (width > 0 && height > 0) dockview.layout(width, height)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [dockview])

  useEffect(() => {
    if (!dockview || restorePending) return
    if (isMobile) {
      compact.compact(dockview)
    } else {
      layoutDrafts.flush()
      compact.expand(dockview)
    }
  }, [compact, dockview, isMobile, layoutDrafts, restorePending])

  const reopenTab = useCallback(() => {
    const history = closedTabs.current
    if (!dockview || !history) return
    const tab = history.reopenPanel()
    setCanReopenTab(history.size > 0)
    const panel =
      tab &&
      reopenedPanel(tab, (groupId) => Boolean(dockview.getGroup(groupId)))
    if (panel) dockview.addPanel(panel)
  }, [dockview])

  // A repository with no tabs left has nothing else the shortcut could mean, so it closes itself.
  useTabShortcuts({
    closeTab: useCallback(() => {
      const panel = dockview?.activePanel
      if (panel) panel.api.close()
      else onCloseRepository()
    }, [dockview, onCloseRepository]),
    reopenTab,
  })

  const openedWorktree =
    openedRepository?.project === project ? openedRepository.worktree : null
  const fallbackWorktree = useRef(openedWorktree)
  useLayoutEffect(() => {
    fallbackWorktree.current = openedWorktree
  }, [openedWorktree])
  // Waits for the saved layout to settle, so the restore cannot replace the tab this adds.
  useEffect(() => {
    if (!dockview || !params || restorePending || !openedWorktree) return
    showWorktreeGraph(dockview, params, openedWorktree)
    onOpenedRepositoryShown()
  }, [
    dockview,
    onOpenedRepositoryShown,
    openedWorktree,
    params,
    restorePending,
  ])

  // A layout cleanup runs before dockview disposes itself, so the final save still captures floating groups.
  useLayoutEffect(() => {
    if (!dockview) return
    const clientId = settingsClientId(isDesktop, localStorage)
    let repositoryParams: RepositoryPanelParams | null = null
    let cancelled = false
    const layoutSave = repositoryLayoutSaveScheduler(
      () =>
        layoutRestore.canSave ?
          {
            project,
            layout: {
              version: REPOSITORY_LAYOUT_VERSION,
              layout: compact.snapshot(dockview),
            },
          }
        : null,
      (snapshot, keepalive) => {
        // The save scheduler has already round-tripped the snapshot through JSON.
        const args = {
          clientId,
          ...snapshot,
          layout: snapshot.layout as unknown as JsonValue,
        }
        return keepalive ? saveProjectLayout(args, true) : saveLayout(args)
      },
      (error) => {
        toast.error("Could not save repository layout", {
          description: String(error),
        })
      },
      layoutDrafts.flush,
    )
    const layoutRestore = repositoryLayoutRestoreController(
      layoutSave.schedule,
      () => setRestorePending(false),
    )
    const unsubscribeDraftChanges = layoutDrafts.subscribe(
      layoutRestore.changed,
    )
    const updateWatch = () => {
      const panels = dockview.panels
      setWatch(
        panels.some((panel) => panel.api.component === "graph") ? "graph"
        : isDesktop && panels.length ? "files"
        : null,
      )
    }
    const layoutSubscription = dockview.onDidLayoutChange(() => {
      for (const group of emptyGroupsToDrop(dockview.groups)) {
        dockview.removeGroup(group)
      }
      layoutRestore.changed()
    })
    const panelAddedSubscription = dockview.onDidAddPanel(() => {
      updateWatch()
      layoutRestore.userAction()
    })
    const overlaySubscription = dockview.onWillShowOverlay((overlay) => {
      if (compact.active && overlay.position !== "center") {
        overlay.preventDefault()
      }
    })
    const history = closedTabHistory()
    closedTabs.current = history
    const syncReopenTab = () => setCanReopenTab(history.size > 0)
    const willMutateSubscription = dockview.onWillMutateLayout((mutation) => {
      layoutDrafts.flush()
      history.beginMutation(mutation.kind, dockview.panels)
    })
    const didMutateSubscription = dockview.onDidMutateLayout(() => {
      history.endMutation()
      syncReopenTab()
    })
    const panelRemovedSubscription = dockview.onDidRemovePanel((panel) => {
      updateWatch()
      history.closePanel(panel)
    })
    const pageHideUnlisten = listenForRepositoryLayoutPageHide(
      window,
      layoutSave.flushOnPageHide,
    )
    const unregisterLayoutFlush = registerLayoutFlush(layoutSave.flush)
    const addFallbackPanel = () => {
      if (!repositoryParams) return
      dockview.addPanel({
        component: "graph",
        id: "repository-graph",
        params: fallbackGraphParams(repositoryParams, fallbackWorktree.current),
        tabComponent: "graph",
        title: "Graph",
      })
    }
    void (async () => {
      try {
        const stored = await invoke("project_layout", {
          clientId,
          project,
        })
        if (cancelled || !layoutRestore.pending) {
          return
        }
        const storedParams = repositoryParamsAt(stored.path)
        repositoryParams = storedParams
        setRepositoryPath(stored.path)
        const layout = usableRepositoryLayout(stored.layout)
        if (layout) {
          const invalidPanelIds = await unresolvablePanelIds(
            layout,
            (panelPath, revision) =>
              invoke("resolve_revision", {
                repoPath: panelPath,
                revision,
              }),
          )
          if (cancelled) {
            return
          }
          // Dockview renders a tab's React contents a render after the tab, which paints it empty.
          flushSync(() =>
            layoutRestore.restored(() => {
              if (!restoreRepositoryLayout(dockview, layout, invalidPanelIds)) {
                addFallbackPanel()
              }
              if (fallbackWorktree.current) {
                showWorktreeGraph(
                  dockview,
                  storedParams,
                  fallbackWorktree.current,
                )
              }
              // A tab the restore drops points at a revision that is gone, and nobody closed it.
              history.clear()
              syncReopenTab()
            }),
          )
          return
        }
        flushSync(() => layoutRestore.restored(addFallbackPanel))
      } catch (error) {
        if (cancelled) return
        if (!repositoryParams) {
          const home = await invoke("project_by_id", {
            project,
          }).catch(() => null)
          if (cancelled) return
          if (home) {
            repositoryParams = repositoryParamsAt(home.path)
            setRepositoryPath(home.path)
          }
        }
        if (!flushSync(() => layoutRestore.failed(addFallbackPanel))) {
          return
        }
        toast.error("Could not load repository layout", {
          description: String(error),
        })
      }
    })()
    return () => {
      layoutSave.dispose()
      cancelled = true
      closedTabs.current = null
      unregisterLayoutFlush()
      unsubscribeDraftChanges()
      pageHideUnlisten()
      layoutSubscription.dispose()
      panelAddedSubscription.dispose()
      overlaySubscription.dispose()
      willMutateSubscription.dispose()
      didMutateSubscription.dispose()
      panelRemovedSubscription.dispose()
    }
  }, [
    compact,
    dockview,
    layoutDrafts,
    project,
    registerLayoutFlush,
    saveLayout,
  ])

  return (
    <main
      className={`h-full min-w-0 flex-1 bg-(--workspace-surface) px-0.75 pb-0.75 max-md:p-0 ${phone ? "flex flex-col" : ""}`}
    >
      <RepositoryContext.Provider value={params}>
        <ReopenTabContext.Provider value={canReopenTab ? reopenTab : undefined}>
          <LayoutRestorePendingContext.Provider value={restorePending}>
            <RepositoryLayoutDraftsContext.Provider value={layoutDrafts}>
              {phone && dockview && (
                <PhoneTabStrip
                  api={dockview}
                  prefix={<ShowSidebarControls />}
                  renderActions={(activePanel) => (
                    <NewTabAction
                      activePanel={activePanel}
                      containerApi={dockview}
                    />
                  )}
                  renderPreview={renderPhoneTabPreview}
                  renderTab={(panel) => (
                    <RepositoryPhoneTab containerApi={dockview} panel={panel} />
                  )}
                />
              )}
              <div
                className={phone ? "min-h-0 flex-1" : "h-full"}
                ref={container}
              >
                <WatchedProjectContext value={watchedProject}>
                  <RepositorySyncContext value={sync}>
                    <DockviewReact
                      components={repositoryPanels}
                      disableAutoResizing
                      disableFloatingGroups={isMobile}
                      disableTabsOverflowList
                      dndStrategy="pointer"
                      onReady={(event) => {
                        setDockview(event.api)
                        if (container.current) {
                          event.api.layout(
                            container.current.clientWidth,
                            container.current.clientHeight,
                          )
                        }
                      }}
                      prefixHeaderActionsComponent={
                        RepositoryPrefixHeaderActions
                      }
                      rightHeaderActionsComponent={RepositoryHeaderActions}
                      tabComponents={repositoryTabs}
                      theme={repositoryDockviewTheme}
                      watermarkComponent={EmptyRepository}
                    />
                  </RepositorySyncContext>
                </WatchedProjectContext>
              </div>
            </RepositoryLayoutDraftsContext.Provider>
          </LayoutRestorePendingContext.Provider>
        </ReopenTabContext.Provider>
      </RepositoryContext.Provider>
    </main>
  )
})
