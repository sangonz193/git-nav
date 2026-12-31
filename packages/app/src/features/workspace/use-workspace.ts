import type { Project } from "@workspace/ipc/generated/Project"
import type { ActiveProject } from "@workspace/ipc/generated/ActiveProject"
import type { OpenedRepository } from "@workspace/ipc/generated/OpenedRepository"
import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { listen } from "@tauri-apps/api/event"
import { getCurrentWindow } from "@tauri-apps/api/window"
import {
  useCallback,
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react"

import { toast } from "sonner"
import { invoke, isDemo, isDesktop } from "@/lib/ipc"
import {
  onRepositoryOpened,
  openRepository,
  openRepositoryInNewWindow,
} from "@/lib/navigation"
import { UNFOCUSED_SLOWDOWN } from "../commit-graph/repository-sync"
import {
  EMPTY_WORKSPACE,
  isWorkspaceState,
  projectAfterRemoving,
  type WorkspaceState,
} from "./workspace"

const REPOSITORIES_OPENED_EVENT = "repositories-opened"
const SIDEBAR_PROJECTS_CHANGED_EVENT = "sidebar-projects-changed"
const SIDEBAR_REFRESH_INTERVAL = 30_000
const BROWSER_WORKSPACE_KEY = "git-nav.workspace"
// A stalled save must not leave the sidebar unresponsive, the same bound a closing window gets.
const LAYOUT_FLUSH_TIMEOUT = 1_000
const useBackendSession = isDesktop || isDemo

export const sidebarProjectsOptions = queryOptions({
  queryKey: ["sidebar-projects"],
  queryFn: () => invoke("sidebar_projects"),
  refetchInterval: () =>
    SIDEBAR_REFRESH_INTERVAL * (document.hasFocus() ? 1 : UNFOCUSED_SLOWDOWN),
})

export const windowSessionOptions = queryOptions({
  queryKey: ["window-session"],
  queryFn: () => invoke("window_session"),
})

function storedBrowserWorkspace() {
  try {
    const stored: unknown = JSON.parse(
      sessionStorage.getItem(BROWSER_WORKSPACE_KEY) ?? "null",
    )
    return isWorkspaceState(stored) ? stored : EMPTY_WORKSPACE
  } catch {
    return EMPTY_WORKSPACE
  }
}

function reportError(message: string) {
  return (error: unknown) => {
    toast.error(message, { description: String(error) })
  }
}

export function useWorkspace(
  layoutFlush: RefObject<(() => Promise<void>) | null>,
) {
  const queryClient = useQueryClient()
  const [state, setState] = useState<WorkspaceState | null>(() =>
    useBackendSession ? null : storedBrowserWorkspace(),
  )
  const currentState = useRef(state)
  useLayoutEffect(() => {
    currentState.current = state
  }, [state])
  const [requestedRepository] = useState(() =>
    isDesktop ? null : (
      new URLSearchParams(window.location.search).get("repository")
    ),
  )
  const saving = useRef<Promise<unknown>>(Promise.resolve())
  const [openedRepository, setOpenedRepository] =
    useState<OpenedRepository | null>(null)
  const projects = useQuery(sidebarProjectsOptions)
  const refreshProjects = useCallback(
    () => queryClient.invalidateQueries(sidebarProjectsOptions),
    [queryClient],
  )

  const flushLayout = useCallback(async () => {
    let timeout: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      layoutFlush.current?.(),
      new Promise((resolve) => {
        timeout = setTimeout(resolve, LAYOUT_FLUSH_TIMEOUT)
      }),
    ])
    clearTimeout(timeout)
  }, [layoutFlush])

  const clearOpenedRepository = useCallback(() => setOpenedRepository(null), [])

  const { mutateAsync: clearWindowProject } = useMutation({
    mutationFn: (project: string) =>
      invoke("clear_window_project", { project }),
  })

  const clear = useCallback(
    async (active: ActiveProject) => {
      if (useBackendSession) await clearWindowProject(active.project)
      setOpenedRepository(null)
      setState((current) =>
        current?.active?.project === active.project ?
          { active: null }
        : current,
      )
    },
    [clearWindowProject],
  )

  const showLocally = useCallback(
    async (
      active: ActiveProject | null,
      opened: OpenedRepository | null = null,
    ) => {
      await flushLayout()
      if (!active && currentState.current?.active) {
        await clear(currentState.current.active)
      } else {
        setOpenedRepository(opened)
        setState((current) => current && { active })
      }
    },
    [clear, flushLayout],
  )

  const { mutateAsync: openProject } = useMutation({
    mutationFn: openRepository,
  })

  const show = useCallback(
    async (project: Pick<Project, "id" | "path"> | null) => {
      if (isDesktop && project) {
        await openProject(project.path).catch(
          reportError("Could not open the repository"),
        )
      } else {
        await showLocally(project && { project: project.id }).catch(
          reportError("Could not close the repository"),
        )
      }
    },
    [openProject, showLocally],
  )

  useEffect(() => {
    const refreshOnFocus = () => void refreshProjects()
    window.addEventListener("focus", refreshOnFocus)
    return () => window.removeEventListener("focus", refreshOnFocus)
  }, [refreshProjects])

  const listed = useMemo(() => projects.data ?? [], [projects.data])

  useEffect(() => {
    if (!isDesktop) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void listen(SIDEBAR_PROJECTS_CHANGED_EVENT, () => void refreshProjects())
      .then((dispose) => {
        if (disposed) dispose()
        else unlisten = dispose
      })
      .catch(() => undefined)
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [refreshProjects])

  const { mutateAsync: restoreRequested } = useMutation({
    mutationFn: (path: string) => invoke("open_repository", { path }),
  })
  const { mutateAsync: takeOpened } = useMutation({
    mutationFn: () => invoke("take_opened_repositories"),
  })
  const { mutateAsync: saveWindow } = useMutation({
    mutationFn: (state: WorkspaceState) => invoke("save_window_project", state),
  })

  const [listening, setListening] = useState(false)
  const [listenError, setListenError] = useState<unknown>(null)
  const subscribed = useRef(false)
  const loaded = useRef(false)
  const { data: session, error: sessionError } = useQuery({
    ...windowSessionOptions,
    enabled: listening || isDemo,
    // A remount must read the session again rather than restore a cached one.
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })

  const showOpened = useCallback(
    (opened: OpenedRepository[]) => {
      const last = opened.at(-1)
      if (subscribed.current && last) {
        void showLocally({ project: last.project }, last)
      }
    },
    [showLocally],
  )

  const drain = useCallback(
    () =>
      takeOpened()
        .then(showOpened)
        .catch(reportError("Could not open the repository")),
    [showOpened, takeOpened],
  )

  useEffect(() => {
    subscribed.current = true
    let disposed = false

    if (!isDesktop) {
      const unsubscribe = onRepositoryOpened((opened) => {
        void refreshProjects()
        showOpened([opened])
      })
      if (requestedRepository) {
        window.history.replaceState(null, "", window.location.pathname)
        restoreRequested(requestedRepository)
          .then((opened) => {
            void refreshProjects()
            if (!disposed) showOpened([opened])
          })
          .catch(reportError("Could not open the repository"))
      }
      return () => {
        disposed = true
        subscribed.current = false
        unsubscribe()
      }
    }

    let unlisten: (() => void) | undefined
    getCurrentWindow()
      .listen(REPOSITORIES_OPENED_EVENT, () => {
        if (loaded.current) void drain()
      })
      .then((dispose) => {
        if (disposed) {
          dispose()
          return
        }
        unlisten = dispose
        setListening(true)
      })
      .catch((error: unknown) => {
        if (!disposed) setListenError(error)
      })
    return () => {
      disposed = true
      subscribed.current = false
      unlisten?.()
    }
  }, [
    drain,
    refreshProjects,
    requestedRepository,
    restoreRequested,
    showOpened,
  ])

  const restoreError = sessionError ?? listenError
  useEffect(() => {
    // Only the first read restores the window, so a later one cannot replace what it shows.
    if (loaded.current || (!session && !restoreError)) return
    loaded.current = true
    setState((current) =>
      session ? { active: session.active } : (current ?? EMPTY_WORKSPACE),
    )
    if (!session) reportError("Could not restore this window")(restoreError)
    void drain()
  }, [drain, restoreError, session])

  useEffect(() => {
    if (!state || state === EMPTY_WORKSPACE) return
    if (useBackendSession) {
      saving.current = saving.current.then(() =>
        saveWindow(state).catch(
          reportError("Could not save what this window shows"),
        ),
      )
      return
    }
    try {
      sessionStorage.setItem(BROWSER_WORKSPACE_KEY, JSON.stringify(state))
    } catch {
      // Without storage the window still works for as long as the page stays open.
    }
  }, [saveWindow, state])

  const { mutateAsync: remove } = useMutation({
    mutationFn: async (project: string) => {
      try {
        await invoke("remove_sidebar_project", { project })
      } catch (error) {
        reportError("Could not remove the project")(error)
        return
      }
      void refreshProjects()
      if (currentState.current?.active?.project !== project) return
      await flushLayout()
      const active = currentState.current?.active
      if (active?.project !== project) return
      const next = projectAfterRemoving(listed, project)
      if (isDesktop) {
        try {
          await clear(active)
        } catch (error) {
          reportError("Could not close the repository")(error)
          return
        }
        if (next) await show(next)
      } else {
        setOpenedRepository(null)
        setState((current) =>
          current?.active?.project === project ?
            { active: next ? { project: next.id } : null }
          : current,
        )
      }
    },
  })

  const { mutateAsync: openWindow } = useMutation({
    mutationFn: openRepositoryInNewWindow,
  })

  const openInNewWindow = useCallback(
    async (target: Pick<Project, "id" | "path">) => {
      const showsTarget = state?.active?.project === target.id
      try {
        if (isDesktop) {
          if (showsTarget) await flushLayout()
          await openWindow(target.path)
        } else {
          await openRepositoryInNewWindow(target.path)
        }
        if (showsTarget) {
          if (!isDesktop) await flushLayout()
          await clear({ project: target.id })
        }
      } catch (error) {
        reportError("Could not open a new window")(error)
      }
    },
    [clear, flushLayout, openWindow, state],
  )

  return {
    state,
    projects: listed,
    projectsLoading: projects.isPending,
    projectsError: projects.error ? String(projects.error) : null,
    show,
    remove,
    openInNewWindow,
    openedRepository,
    clearOpenedRepository,
  }
}
