import type { DemoHandlers } from "./handlers"
import type { BranchPullRequest } from "@workspace/app/lib/generated/BranchPullRequest"
import { worktreeAt, type Repository } from "./repository"

export function pullRequestHandlers(repo: Repository) {
  return {
    branch_pull_requests: ({ repoPath }) => {
      worktreeAt(repo, repoPath)
      return repo.pullRequests
        .map(
          ({ branch, remote, host, repository, number, state, title, url }) =>
            ({
              branch,
              remote,
              host,
              repository,
              number,
              state,
              title,
              url,
            }) satisfies BranchPullRequest,
        )
        .sort((a, b) =>
          a.branch < b.branch ? -1
          : a.branch > b.branch ? 1
          : 0,
        )
    },
  } satisfies DemoHandlers
}
