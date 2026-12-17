import type { DemoHandlers } from "./handlers"
import type { ConflictPrediction } from "@workspace/app/lib/generated/ConflictPrediction"
import { commonAncestor, resolve } from "./history"
import { subject, type Repository } from "./repository"
import { mergeTrees } from "./tree-merge"

export function mergePredictionHandlers(repo: Repository) {
  return {
    predict_merge_conflicts: ({ repoPath, source, into }) => {
      const commit = resolve(repo, repoPath, source)
      const head = resolve(repo, repoPath, into)
      const base = commonAncestor(repo, commit, head)
      if (!base)
        return {
          outcome: "unknown",
          reason: "fatal: refusing to merge unrelated histories",
        } satisfies ConflictPrediction
      const sourceCommit = repo.commits.get(commit)!
      const { conflicts } = mergeTrees(
        repo,
        repo.commits.get(base)!.files,
        repo.commits.get(head)!.files,
        sourceCommit.files,
        [into, source],
      )
      return (
        conflicts.size ?
          {
            outcome: "conflicts",
            commit,
            subject: subject(sourceCommit.message),
            files: [...conflicts.keys()],
          }
        : { outcome: "clean" }) satisfies ConflictPrediction
    },
  } satisfies DemoHandlers
}
