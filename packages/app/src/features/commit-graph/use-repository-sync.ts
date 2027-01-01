import type { SyncReason } from "@workspace/ipc/generated/SyncReason"
import type { SyncStatus } from "@workspace/ipc/generated/SyncStatus"
import type { SyncedEvent } from "@workspace/ipc/generated/SyncedEvent"
import { autoFetchSetting } from "@workspace/ipc/constants"
import { invoke, isDesktop } from "@/lib/ipc"
import { saveSetting } from "@/lib/settings"
import { listen } from "@tauri-apps/api/event"
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react"

import {
  createClientId,
  FOCUS_DEBOUNCE,
  SYNCED_EVENT,
  WATCH_INTERVAL,
} from "./repository-sync"

export const WatchedProjectContext = createContext<string | null>(null)
export const RepositorySyncContext = createContext<
  ReturnType<typeof useRepositoryWatch>["sync"] | null
>(null)

export function useWatchedProject() {
  return useContext(WatchedProjectContext)
}

export function useRepositoryWatch(
  project: string,
  repoPath: string | null,
  hasGraph: boolean,
  setRepositoryPath: (path: string) => void,
) {
  const [status, setStatus] = useState<SyncStatus | null>(null)
  const [watchedProject, setWatchedProject] = useState<string | null>(null)
  const [clientId] = useState(createClientId)
  const unregistering = useRef(Promise.resolve())
  const active = useRef(false)
  const watching = repoPath !== null

  const unwatch = useCallback(() => {
    unregistering.current = unregistering.current.then(async () => {
      await invoke(
        "unwatch_repository",
        { clientId },
        { keepalive: true },
      ).catch(() => undefined)
    })
  }, [clientId])

  useEffect(() => {
    if (!watching) return
    active.current = true
    return () => {
      active.current = false
      setWatchedProject(null)
      setStatus(null)
      unwatch()
    }
  }, [unwatch, watching])

  useEffect(() => {
    if (!repoPath) return
    let disposed = false
    let latest = 0
    const watch = () => {
      const request = ++latest
      const current = () => !disposed && request === latest
      void unregistering.current.then(async () => {
        if (!current()) return
        try {
          const next = await invoke("watch_repository", {
            clientId,
            isVisible: hasGraph && !document.hidden,
            repoPath,
          })
          if (current()) {
            if (hasGraph) setStatus(next)
            setWatchedProject(
              isDesktop && next.isWatchingFiles ? next.projectId : null,
            )
          }
        } catch {
          if (!current()) return
          setWatchedProject(null)
          const home = await invoke("project_by_id", { project }).catch(
            () => null,
          )
          if (current() && home) setRepositoryPath(home.path)
        } finally {
          if (!active.current) unwatch()
        }
      })
    }
    watch()
    const interval = window.setInterval(watch, WATCH_INTERVAL)
    document.addEventListener("visibilitychange", watch)
    return () => {
      disposed = true
      window.clearInterval(interval)
      document.removeEventListener("visibilitychange", watch)
    }
  }, [clientId, hasGraph, project, repoPath, setRepositoryPath, unwatch])

  useEffect(() => {
    if (!isDesktop || !hasGraph) return
    const listening = listen<SyncedEvent>(SYNCED_EVENT, ({ payload }) => {
      setStatus((current) =>
        current?.projectId === payload.projectId ? payload.status : current,
      )
    }).catch(() => undefined)
    return () => {
      void listening.then((unlisten) => unlisten?.())
    }
  }, [hasGraph])

  return { sync: { status, setStatus }, watchedProject }
}

export function useRepositorySync(repoPath: string) {
  const { status, setStatus } = useContext(RepositorySyncContext)!
  const refresh = useCallback(
    (reason: SyncReason) =>
      invoke("refresh_repository", { repoPath, reason }).then((next) => {
        setStatus(next)
        return next
      }),
    [setStatus, repoPath],
  )

  useEffect(() => {
    let focusTimeout: number | null = null
    const refreshOnFocus = () => {
      if (focusTimeout !== null) {
        window.clearTimeout(focusTimeout)
      }
      focusTimeout = window.setTimeout(() => {
        focusTimeout = null
        if (!document.hidden) {
          refresh("focus").catch(() => undefined)
        }
      }, FOCUS_DEBOUNCE)
    }
    window.addEventListener("focus", refreshOnFocus)
    document.addEventListener("visibilitychange", refreshOnFocus)
    return () => {
      if (focusTimeout !== null) {
        window.clearTimeout(focusTimeout)
      }
      window.removeEventListener("focus", refreshOnFocus)
      document.removeEventListener("visibilitychange", refreshOnFocus)
    }
  }, [refresh])

  const setAutoFetch = useCallback(
    async (enabled: boolean) => {
      if (!status) {
        return
      }
      await saveSetting(autoFetchSetting(status.projectId), enabled)
      setStatus((current) => current && { ...current, autoFetch: enabled })
      return refresh("focus").catch(() => undefined)
    },
    [refresh, setStatus, status],
  )

  return { refresh, setAutoFetch, status }
}
