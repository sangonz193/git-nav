import type { RepositoryChange } from "@workspace/ipc/generated/RepositoryChange"
import { listen } from "@tauri-apps/api/event"
import { useEffect } from "react"

import {
  CHANGED_EVENT,
  UNFOCUSED_SLOWDOWN,
  WORKTREE_STATUS_INTERVAL,
} from "./repository-sync"
import type { WorktreeStatusScope } from "./worktree-status-cache"

const OTHER_WORKTREES_TICKS = 6
const FULL_READ_TICKS = 60

export function useWorktreeChanges({
  projectId,
  refreshWorktreeStatus,
  repoPath,
}: {
  projectId: string | null
  refreshWorktreeStatus: (
    scope: WorktreeStatusScope,
    isDisposed: () => boolean,
    requireFresh?: boolean,
  ) => Promise<void>
  repoPath: string
}) {
  useEffect(() => {
    if (projectId === null) {
      return
    }
    let disposed = false
    let ticks = 0
    let unfocusedTicks = 0
    const changed = new Set<string>()
    const recentlyRead = new Set<string>()
    const isDisposed = () => disposed
    let reading = false
    const readChanged = () => {
      if (disposed || document.hidden || reading) return
      const paths = [...changed].filter((path) => !recentlyRead.has(path))
      if (paths.length === 0) {
        return
      }
      for (const path of paths) {
        changed.delete(path)
        recentlyRead.add(path)
      }
      reading = true
      void refreshWorktreeStatus(paths, isDisposed).finally(() => {
        reading = false
        readChanged()
      })
    }
    const readOnReturn = () => {
      if (!document.hidden) {
        recentlyRead.clear()
        changed.add(repoPath)
        readChanged()
      }
    }
    const interval = window.setInterval(() => {
      if (
        document.hidden ||
        (!document.hasFocus() && ++unfocusedTicks % UNFOCUSED_SLOWDOWN !== 0)
      ) {
        return
      }
      ticks += 1
      if (ticks % FULL_READ_TICKS === 0) {
        changed.clear()
        void refreshWorktreeStatus("all", isDisposed, true)
        return
      }
      for (const path of recentlyRead) {
        if (path === repoPath || ticks % OTHER_WORKTREES_TICKS === 0) {
          recentlyRead.delete(path)
        }
      }
      readChanged()
    }, WORKTREE_STATUS_INTERVAL)
    window.addEventListener("focus", readOnReturn)
    document.addEventListener("visibilitychange", readOnReturn)
    const listening = listen<RepositoryChange>(CHANGED_EVENT, ({ payload }) => {
      if (payload.projectId !== projectId) {
        return
      }
      for (const path of payload.worktreePaths) {
        changed.add(path)
      }
      if (payload.isShared) {
        changed.add(repoPath)
      }
      readChanged()
    })
    void listening.then(() => {
      if (!disposed) void refreshWorktreeStatus("all", isDisposed, true)
    })
    return () => {
      disposed = true
      window.clearInterval(interval)
      window.removeEventListener("focus", readOnReturn)
      document.removeEventListener("visibilitychange", readOnReturn)
      void listening.then((unlisten) => unlisten())
    }
  }, [projectId, refreshWorktreeStatus, repoPath])
}
