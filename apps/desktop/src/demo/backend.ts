import { createDispatcher } from "./handlers"
import { diffHandlers } from "./diff"
import { graphHandlers } from "./graph"
import { historyHandlers } from "./history"
import { mergePredictionHandlers } from "./merge-prediction"
import { indexHandlers } from "./index-writes"
import { refHandlers } from "./refs-writes"
import type { Repository } from "./repository"
import { repository } from "./seed"
import { inertHandlers, sessionHandlers } from "./session"
import { worktreeHandlers } from "./worktrees"

export { imageUrl } from "./diff"

export function createDemoBackend(repo: Repository) {
  return createDispatcher({
    ...graphHandlers(repo),
    ...historyHandlers(repo),
    ...diffHandlers(repo),
    ...worktreeHandlers(repo),
    ...indexHandlers(repo),
    ...refHandlers(repo),
    ...mergePredictionHandlers(repo),
    ...sessionHandlers(repo),
    ...inertHandlers,
  })
}

export const invoke = createDemoBackend(repository)
