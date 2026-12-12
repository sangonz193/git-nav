import { expect, test } from "bun:test"
import { cleanupHandlers } from "./cleanup"
import { gitObject } from "./objects"
import { fixedSeedAnchor, seedRepository } from "./seed"

test("finds the squash candidate and only fast-forwards eligible worktrees", () => {
  const repo = seedRepository(fixedSeedAnchor)
  const args = {
    repoPath: repo.path,
    options: {
      deleteMergedPullRequestBranches: false,
      deleteMergedBranches: true,
      deleteSquashMergedBranches: true,
      includeRemoteBranches: false,
    },
  }
  const {
    preview_cleanup_candidates,
    preview_fast_forward_candidates,
    fast_forward_merged_branches,
  } = cleanupHandlers(repo)
  expect(preview_cleanup_candidates(args)).toContainEqual({
    branch: "feature/gpx",
    reference: "refs/heads/feature/gpx",
    reasons: ["squashedIntoDefaultBranch"],
    missingWorktrees: [],
  })
  const { target, candidates } = preview_fast_forward_candidates(args)
  expect(candidates).toContainEqual({
    branch: "release/spring",
    worktree: "/demo/fieldnotes-spring",
    blocker: null,
  })
  const reply = fast_forward_merged_branches({
    ...args,
    target,
    branches: ["release/spring", "feature/gpx"],
  })
  expect(reply.moved).toEqual(["release/spring"])
  expect(repo.worktrees.get("/demo/fieldnotes-spring")!.files).toEqual(
    repo.commits.get(repo.refs.get(target)!)!.files,
  )
})

test("fast-forward reports a branch whose untracked file would be overwritten", () => {
  const repo = seedRepository(fixedSeedAnchor)
  const worktree = repo.worktrees.get("/demo/fieldnotes-spring")!
  const before = repo.refs.get(worktree.head)!
  const path = "src/gpx.ts"
  const entry = {
    mode: "100644" as const,
    oid: repo.store(gitObject("blob", "Scratch GPX code\n")),
  }
  worktree.files.set(path, entry)
  const options = {
    deleteMergedPullRequestBranches: false,
    deleteMergedBranches: true,
    deleteSquashMergedBranches: false,
    includeRemoteBranches: false,
  }
  const result = cleanupHandlers(repo).fast_forward_merged_branches({
    repoPath: repo.path,
    target: "refs/remotes/origin/main",
    branches: ["release/spring"],
    options,
  })
  expect(result).toMatchObject({
    moved: [],
    failed: [
      {
        branch: "release/spring",
        message: expect.stringContaining("would be overwritten by merge"),
      },
    ],
    updates: [],
  })
  expect(repo.refs.get(worktree.head)).toBe(before)
  expect(worktree.files.get(path)).toEqual(entry)
})

test("keeps PR-only cleanup available when the configured default tip is gone", () => {
  const repo = seedRepository(fixedSeedAnchor)
  repo.defaultBranch = "refs/heads/deleted"
  repo.remotes.set("origin", "https://github.com/example/fieldnotes.git")
  repo.pullRequests.splice(0, repo.pullRequests.length, {
    branch: "ui/compact",
    remote: "origin",
    host: "github.com",
    repository: "example/fieldnotes",
    number: 1,
    state: "merged",
    title: "Add a compact trail view",
    url: "https://github.com/example/fieldnotes/pull/1",
    headSha: repo.refs.get("refs/heads/ui/compact")!,
    mergeCommitSha: null,
  })
  const { inferred_squash_merge_edges, preview_cleanup_candidates } =
    cleanupHandlers(repo)
  expect(inferred_squash_merge_edges({ repoPath: repo.path })).toEqual([])
  expect(
    preview_cleanup_candidates({
      repoPath: repo.path,
      options: {
        deleteMergedPullRequestBranches: true,
        deleteMergedBranches: false,
        deleteSquashMergedBranches: false,
        includeRemoteBranches: false,
      },
    }),
  ).toEqual([
    {
      branch: "ui/compact",
      reference: "refs/heads/ui/compact",
      reasons: ["squashMergedPullRequest"],
      missingWorktrees: [],
    },
  ])
})
