import { createDispatcher } from "./handlers"
import { cleanupHandlers } from "./cleanup"
import { branchHistoryHandlers } from "./branch-history"
import { diffHandlers } from "./diff"
import { graphHandlers } from "./graph"
import { historyHandlers } from "./history"
import { mergePredictionHandlers } from "./merge-prediction"
import { indexHandlers } from "./index-writes"
import { pullRequestHandlers } from "./pull-requests"
import { refHandlers } from "./refs-writes"
import { remoteWriteHandlers } from "./remote-writes"
import { replayHandlers } from "./replay"
import type { Repository } from "./repository"
import { repository } from "./seed"
import { inertHandlers, sessionHandlers } from "./session"
import { stashHandlers } from "./stash-writes"
import { watchHandlers } from "./watch"
import { worktreeHandlers } from "./worktrees"

export { imageUrl } from "./diff"

export function createDemoBackend(repo: Repository) {
  const session = sessionHandlers(repo)
  return createDispatcher({
    ...graphHandlers(repo),
    ...historyHandlers(repo),
    ...diffHandlers(repo),
    ...worktreeHandlers(repo),
    ...indexHandlers(repo),
    ...refHandlers(repo),
    ...mergePredictionHandlers(repo),
    ...branchHistoryHandlers(repo),
    ...replayHandlers(repo),
    ...cleanupHandlers(repo),
    ...remoteWriteHandlers(repo),
    ...pullRequestHandlers(repo),
    ...session,
    ...stashHandlers(repo),
    ...watchHandlers(repo, (key) => session.settings()[key]),
    ...inertHandlers,
  })
}

export const invoke = createDemoBackend(repository)
