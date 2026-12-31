export const SYNCED_EVENT = "repository-synced"
export const CHANGED_EVENT = "repository-changed"
/** How often a window renews its watch; the backend forgets a watcher that misses three renewals. */
export const WATCH_INTERVAL = 20_000
export const FOCUS_DEBOUNCE = 150
export const WORKTREE_STATUS_INTERVAL = 10_000
export const UNFOCUSED_SLOWDOWN = 6

export function createClientId() {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  )
}
