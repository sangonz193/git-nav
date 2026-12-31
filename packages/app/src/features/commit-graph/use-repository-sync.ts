import type { SyncReason } from "@workspace/ipc/generated/SyncReason"
import type { SyncStatus } from "@workspace/ipc/generated/SyncStatus"
import type { SyncedEvent } from "@workspace/ipc/generated/SyncedEvent"
import { autoFetchSetting } from "@workspace/ipc/constants"
import { invoke, isDesktop } from "@/lib/ipc"
import { saveSetting } from "@/lib/settings"
import { listen } from "@tauri-apps/api/event"
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"

import {
  createClientId,
  FOCUS_DEBOUNCE,
  SYNCED_EVENT,
  WATCH_INTERVAL,
} from "./repository-sync"

const watchedProjects = new Map<string, string>()
const watchedProjectListeners = new Set<() => void>()

function setWatchedProject(clientId: string, status?: SyncStatus) {
  if (isDesktop && status?.isWatchingFiles) {
    watchedProjects.set(clientId, status.projectId)
  } else {
    watchedProjects.delete(clientId)
  }
  for (const listener of watchedProjectListeners) {
    listener()
  }
}

function subscribeToWatchedProject(listener: () => void) {
  watchedProjectListeners.add(listener)
  return () => watchedProjectListeners.delete(listener)
}

export function useWatchedProject() {
  return useSyncExternalStore(
    subscribeToWatchedProject,
    () => watchedProjects.values().next().value ?? null,
  )
}

export function useRepositorySync(repoPath: string) {
  const [status, setStatus] = useState<SyncStatus | null>(null)
  const latestStatus = useRef<SyncStatus | null>(null)

  const applyStatus = useCallback((next: SyncStatus) => {
    latestStatus.current = next
    setStatus(next)
  }, [])

  const refresh = useCallback(
    (reason: SyncReason) =>
      invoke("refresh_repository", { repoPath, reason }).then((next) => {
        applyStatus(next)
        return next
      }),
    [applyStatus, repoPath],
  )

  useEffect(() => {
    let disposed = false
    let focusTimeout: number | null = null
    const clientId = createClientId()
    latestStatus.current = null
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setStatus(null)
    const watch = () =>
      invoke("watch_repository", {
        clientId,
        isVisible: !document.hidden,
        repoPath,
      })
        .then((next) => {
          if (!disposed) {
            applyStatus(next)
            setWatchedProject(clientId, next)
          }
        })
        .catch(() => setWatchedProject(clientId))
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
    const watchOnVisibility = () => {
      void watch()
      if (!document.hidden) {
        refreshOnFocus()
      }
    }

    void watch()
    const interval = window.setInterval(watch, WATCH_INTERVAL)
    window.addEventListener("focus", refreshOnFocus)
    document.addEventListener("visibilitychange", watchOnVisibility)
    let unlisten: (() => void) | undefined
    if (isDesktop) {
      void listen<SyncedEvent>(SYNCED_EVENT, ({ payload }) => {
        if (payload.projectId === latestStatus.current?.projectId) {
          applyStatus(payload.status)
        }
      })
        .then((dispose) => {
          if (disposed) {
            dispose()
          } else {
            unlisten = dispose
          }
        })
        .catch(() => undefined)
    }
    return () => {
      disposed = true
      setWatchedProject(clientId)
      window.clearInterval(interval)
      if (focusTimeout !== null) {
        window.clearTimeout(focusTimeout)
      }
      window.removeEventListener("focus", refreshOnFocus)
      document.removeEventListener("visibilitychange", watchOnVisibility)
      unlisten?.()
      invoke("unwatch_repository", { clientId }, { keepalive: true }).catch(
        () => undefined,
      )
    }
  }, [applyStatus, refresh, repoPath])

  const setAutoFetch = useCallback(
    async (enabled: boolean) => {
      const current = latestStatus.current
      if (!current) {
        return
      }
      await saveSetting(autoFetchSetting(current.projectId), enabled)
      setStatus((current) => current && { ...current, autoFetch: enabled })
      return refresh("focus").catch(() => undefined)
    },
    [refresh],
  )

  return { refresh, setAutoFetch, status }
}
