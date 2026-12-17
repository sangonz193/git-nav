import type { OpenedRepository } from "@workspace/ipc/generated/OpenedRepository"
import { invoke, isDemo, isDesktop } from "./ipc"

export type WorktreeTarget = "vscode" | "terminal" | "finder"

const openedListeners = new Set<(opened: OpenedRepository) => void>()

export function repositoryUrl(path: string) {
  return `/?${new URLSearchParams({ repository: path })}`
}

// Browser tabs receive resolved projects locally because only desktop windows share backend routing.
export function onRepositoryOpened(
  listener: (opened: OpenedRepository) => void,
) {
  openedListeners.add(listener)
  return () => {
    openedListeners.delete(listener)
  }
}

function announceOpened(opened: OpenedRepository) {
  for (const listener of openedListeners) listener(opened)
}

export async function openRepository(path: string) {
  if (isDesktop) {
    return invoke("open_repository", { path })
  }
  announceOpened(await invoke("open_repository", { path }))
}

export async function openRepositoryInNewWindow(path: string) {
  if (isDesktop) {
    return invoke("open_repository_in_new_window", { path })
  }
  window.open(repositoryUrl(path), "_blank", "noopener")
}

export async function openWorktree(path: string, target: WorktreeTarget) {
  return invoke("open_worktree", { path, target })
}

/**
 * A Tauri webview has nowhere to put a second tab, so the desktop app hands the link to the system
 * browser. The served app is already in one.
 */
export async function openPullRequest(url: string) {
  if (isDemo) return
  if (isDesktop) {
    return invoke("open_url", { url })
  }
  window.open(url, "_blank", "noopener")
}
