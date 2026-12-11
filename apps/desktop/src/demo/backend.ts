import { createDispatcher } from "./handlers"
import { diffHandlers } from "./diff"
import { graphHandlers } from "./graph"
import { historyHandlers } from "./history"
import { repository } from "./seed"
import { worktreeHandlers } from "./worktrees"

export { imageUrl } from "./diff"

export const invoke = createDispatcher({
  ...graphHandlers(repository),
  ...historyHandlers(repository),
  ...diffHandlers(repository),
  ...worktreeHandlers(repository),
})
