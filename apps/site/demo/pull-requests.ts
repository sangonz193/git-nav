import type { DemoHandlers } from "./handlers"
import type { BranchPullRequest } from "@workspace/ipc/generated/BranchPullRequest"
import { peel, reachable } from "./history"
import { worktreeAt, type Repository } from "./repository"

function movedOnRefs(
  repo: Repository,
  { branch, remote, headSha, state }: Repository["pullRequests"][number],
) {
  if (state === "open" || state === "draft") return []
  if (repo.unfetchedCommits.has(headSha)) return []
  const raised = reachable(repo, [headSha])
  return [`refs/remotes/${remote}/${branch}`, `refs/heads/${branch}`].flatMap(
    (tracked) =>
      [...repo.refs.keys()]
        .filter((ref) => {
          const upstream = repo.upstreams.get(ref.replace("refs/heads/", ""))
          return (
            /^refs\/(heads|remotes)\//.test(ref) &&
            (upstream ?? ref) === tracked
          )
        })
        .sort()
        .filter((ref) => !raised.has(peel(repo, ref))),
  )
}

export function pullRequestHandlers(repo: Repository) {
  return {
    branch_pull_requests: ({ repoPath }) => {
      worktreeAt(repo, repoPath)
      return repo.pullRequests
        .map((pullRequest) => {
          const {
            branch,
            remote,
            host,
            repository,
            number,
            state,
            title,
            url,
          } = pullRequest
          return {
            branch,
            remote,
            host,
            repository,
            number,
            state,
            title,
            url,
            movedOnRefs: movedOnRefs(repo, pullRequest),
          } satisfies BranchPullRequest
        })
        .sort((a, b) =>
          a.branch < b.branch ? -1
          : a.branch > b.branch ? 1
          : 0,
        )
    },
  } satisfies DemoHandlers
}
