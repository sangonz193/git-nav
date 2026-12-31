import type { DemoHandlers } from "./handlers"
import { autoFetchSetting } from "@workspace/ipc/constants"
import type { SyncStatus } from "@workspace/ipc/generated/SyncStatus"
import type { TrackStatus } from "@workspace/ipc/generated/TrackStatus"
import { fetchRemotes } from "./remote-writes"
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
  let fetch: TrackStatus = idleTrack()
  let pullRequests: TrackStatus = idleTrack()
  function status() {
    return {
      projectId,
      autoFetch: readSetting(autoFetchSetting(projectId)) !== false,
      fetch,
      pullRequests,
      pullRequestsVersion: pullRequests.succeededAt === null ? null : "seeded",
      isWatchingFiles: false,
    } satisfies SyncStatus
  }
  return {
    refresh_repository: ({ repoPath, reason }) => {
      worktreeAt(repo, repoPath)
      const now = Date.now()
      const track = { ...idleTrack(), completedAt: now, succeededAt: now }
      if (
        reason === "manual" ||
        (status().autoFetch && now - (fetch.completedAt ?? 0) >= 60_000)
      ) {
        fetchRemotes(repo)
        fetch = track
      }
      if (
        reason === "manual" ||
        now - (pullRequests.completedAt ?? 0) >= 30_000
      )
        pullRequests = track
      return status()
    },
    watch_repository: ({ repoPath }) => {
      worktreeAt(repo, repoPath)
      return status()
    },
    unwatch_repository: () => null,
  } satisfies DemoHandlers
}
