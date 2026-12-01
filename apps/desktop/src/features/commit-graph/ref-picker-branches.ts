import { PENDING_OPERATION_LABELS, type RowWorktree } from "./commit-graph"
import { containsMerge, type Operand } from "./commit-operations"

export function blockedReason(
  operationId: string,
  target: Operand,
  branch: string,
  sha: string,
  worktree: RowWorktree | undefined,
) {
  if (worktree?.pendingOperation) {
    return `${worktree.name} is ${PENDING_OPERATION_LABELS[worktree.pendingOperation]}`
  }
  if (operationId === "resetBranch") {
    return target.kind === "commits" && target.tip.hash === sha ?
        `${branch} is already here`
      : null
  }
  if (worktree && worktree.changedFiles > 0) {
    return `${worktree.name} has uncommitted changes`
  }
  if (
    operationId === "cherryPick" &&
    target.kind === "commits" &&
    target.commits.some((commit) => commit.hash === sha)
  ) {
    return `${branch} already has these commits`
  }
  if (operationId === "cherryPick" && containsMerge(target)) {
    return "cherry-picking a merge commit needs a mainline to keep"
  }
  if (operationId === "revert" && containsMerge(target)) {
    return "reverting a merge commit needs a mainline to keep"
  }
  return null
}
