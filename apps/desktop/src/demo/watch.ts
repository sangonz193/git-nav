import type { DemoHandlers } from "./handlers"
import { autoFetchSetting } from "../features/commit-graph/repository-sync"
import type { SyncStatus } from "../lib/generated/SyncStatus"
import type { TrackStatus } from "../lib/generated/TrackStatus"
import { worktreeAt, type Repository } from "./repository"

function idleTrack() {
  return {
    isRunning: false,
    completedAt: null,
    succeededAt: null,
    error: null,
  } satisfies TrackStatus
}

export function watchHandlers(
  repo: Repository,
  readSetting: (key: string) => unknown,
) {
  const projectId = `${repo.path}/.git`
  function status() {
    return {
      projectId,
      autoFetch: readSetting(autoFetchSetting(projectId)) !== false,
      fetch: idleTrack(),
      pullRequests: idleTrack(),
    } satisfies SyncStatus
  }
  return {
    watch_repository: ({ repoPath }) => {
      worktreeAt(repo, repoPath)
      return status()
    },
    unwatch_repository: () => null,
  } satisfies DemoHandlers
}
