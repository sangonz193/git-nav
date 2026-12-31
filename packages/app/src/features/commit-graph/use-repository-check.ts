import type { RepositoryChange } from "@workspace/ipc/generated/RepositoryChange"
import type { DockviewPanelApi } from "dockview-react"
import { listen } from "@tauri-apps/api/event"
import { useEffect, useEffectEvent, type RefObject } from "react"

import { CHANGED_EVENT, UNFOCUSED_SLOWDOWN } from "./repository-sync"
import { useWatchedProject } from "./use-repository-sync"

export function useRepositoryCheck({
  check,
  checkHidden,
  interval,
  isRelevant,
  panel,
}: {
  check: () => Promise<unknown>
  checkHidden?: () => void
  interval: number
  isRelevant: (change: RepositoryChange) => boolean
  panel?: DockviewPanelApi
}) {
  const projectId = useWatchedProject()
  const onCheck = useEffectEvent(check)
  const onCheckHidden = useEffectEvent(() => checkHidden?.())
  const isRelevantChange = useEffectEvent(isRelevant)
  useEffect(() => {
    let disposed = false
    let cooldown: number | null = null
    let isDue = false
    let isRunning = false
    let checkOnReturn = false
    const wait = () => {
      window.clearTimeout(cooldown ?? undefined)
      cooldown = window.setTimeout(
        () => {
          cooldown = null
          if (isDue || projectId === null) run()
        },
        interval * (document.hasFocus() ? 1 : UNFOCUSED_SLOWDOWN),
      )
    }
    const run = () => {
      wait()
      if (isRunning) {
        return
      }
      isDue = false
      if (document.hidden) return
      if (panel?.isVisible === false) {
        onCheckHidden()
        return
      }
      isRunning = true
      void onCheck()
        .catch(() => {
          isDue = true
          if (!disposed && cooldown === null) wait()
        })
        .finally(() => {
          isRunning = false
          if (checkOnReturn && !disposed) {
            checkOnReturn = false
            run()
          }
        })
    }
    const onReturn = () => {
      if (document.hidden) return
      if (isRunning) checkOnReturn = true
      else run()
    }
    window.addEventListener("focus", onReturn)
    document.addEventListener("visibilitychange", onReturn)
    const visibility = panel?.onDidVisibilityChange(
      ({ isVisible }) => isVisible && onReturn(),
    )
    const listening =
      projectId === null ? null : (
        listen<RepositoryChange>(CHANGED_EVENT, ({ payload }) => {
          if (payload.projectId === projectId && isRelevantChange(payload)) {
            isDue = true
            if (cooldown === null) run()
          }
        })
      )
    if (listening) {
      // Covers what changed between the last timed check and the first report.
      void listening.then(() => !disposed && run())
    } else if (panel?.isVisible === false) {
      run()
    } else {
      wait()
    }
    return () => {
      disposed = true
      window.clearTimeout(cooldown ?? undefined)
      window.removeEventListener("focus", onReturn)
      document.removeEventListener("visibilitychange", onReturn)
      visibility?.dispose()
      void listening?.then((unlisten) => unlisten())
    }
  }, [interval, panel, projectId])
}

export async function reloadIfChanged(
  shown: RefObject<Promise<string | null> | null>,
  read: () => Promise<string>,
  reload: () => unknown,
) {
  const reading = shown.current
  const before = await reading
  const now = await read()
  // A reload that started meanwhile read a fingerprint of its own.
  if (shown.current === reading && now !== before) {
    await reload()
  }
}
