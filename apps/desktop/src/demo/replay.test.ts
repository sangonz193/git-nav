import { expect, test } from "bun:test"
import { gitObject } from "./objects"
import { replayHandlers } from "./replay"
import { subject } from "./repository"
import { fixedSeedAnchor, seedRepository } from "./seed"

test("rebase preserves the author and reports the changed branch tip", () => {
  const repo = seedRepository(fixedSeedAnchor)
  const oldHead = repo.refs.get("refs/heads/feature/photos")!
  repo.refs.set("refs/heads/replay", oldHead)
  const origin = repo.refs.get("refs/remotes/origin/main")!
  const { rebase_onto } = replayHandlers(repo)
  const result = rebase_onto({
    repoPath: repo.path,
    branch: "replay",
    onto: "main",
    upstream: origin,
  })
  expect(result).toMatchObject({
    outcome: "completed",
    updates: [{ reference: "refs/heads/replay", before: oldHead }],
  })
  const commit = repo.commits.get(repo.refs.get("refs/heads/replay")!)!
  expect(commit.author).toEqual(repo.commits.get(oldHead)!.author)
  expect(commit.parents).toEqual([repo.refs.get("refs/heads/main")!])
})

test("rebase preserves topology across the seed's compact trail merge", () => {
  const repo = seedRepository(fixedSeedAnchor)
  const worktree = repo.worktrees.get(repo.path)!
  const original = repo.commits.get(repo.refs.get(worktree.head)!)!.files
  worktree.index = new Map(original)
  worktree.files = new Map(original)
  const base = repo.refs.get("refs/heads/release/spring")!
  const onto = repo.storeCommit({
    ...repo.commits.get(base)!,
    parents: [base],
    message: "New base\n",
  })
  const result = replayHandlers(repo).rebase_onto({
    repoPath: repo.path,
    branch: "main",
    upstream: base,
    onto,
  })
  expect(result).toMatchObject({ outcome: "completed" })
  const subjects: string[] = []
  let current = repo.refs.get(worktree.head)!
  while (current !== onto) {
    const commit = repo.commits.get(current)!
    subjects.unshift(subject(commit.message))
    current = commit.parents[0]
  }
  expect(subjects.slice(0, 2)).toEqual([
    "Show distances in meters",
    "Add a compact trail view",
  ])
})

test("reverting a revert produces a reapply title and names empty-range errors", () => {
  const repo = seedRepository(fixedSeedAnchor)
  const tip = repo.refs.get("refs/heads/main")!
  const base = repo.commits.get(tip)!.parents[0]
  repo.refs.set("refs/heads/replay", tip)
  const { revert_range } = replayHandlers(repo)
  const args = { repoPath: repo.path, into: "replay" }
  expect(revert_range({ ...args, base: tip, tip })).toMatchObject({
    outcome: "failed",
    message: "error: empty commit set passed\nfatal: revert failed",
  })
  expect(revert_range({ ...args, base, tip })).toMatchObject({
    outcome: "completed",
  })
  const reverted = repo.refs.get("refs/heads/replay")!
  expect(revert_range({ ...args, base: tip, tip: reverted })).toMatchObject({
    outcome: "completed",
  })
  const reapplied = repo.commits.get(repo.refs.get("refs/heads/replay")!)!
  expect(subject(reapplied.message)).toBe('Reapply "Document GPX export"')
})

test("rebase refuses to overwrite untracked files when checking out the new base", () => {
  const repo = seedRepository(fixedSeedAnchor)
  const worktree = repo.worktrees.get(repo.path)!
  const tip = repo.refs.get(worktree.head)!
  const original = repo.commits.get(tip)!
  const path = "untracked.md"
  const entry = (text: string) => ({
    mode: "100644" as const,
    oid: repo.store(gitObject("blob", text)),
  })
  worktree.index = new Map(original.files)
  worktree.files = new Map(original.files).set(path, entry("Scratch notes"))
  const onto = repo.storeCommit({
    ...original,
    parents: [tip],
    files: new Map(original.files).set(path, entry("Committed notes")),
    message: "New base\n",
  })
  const before = structuredClone(worktree)
  const result = replayHandlers(repo).rebase_onto({
    repoPath: repo.path,
    branch: "main",
    upstream: tip,
    onto,
  })
  expect(result).toMatchObject({
    outcome: "failed",
    message: expect.stringContaining("would be overwritten by checkout"),
  })
  expect(repo.refs.get(worktree.head)).toBe(tip)
  expect(worktree).toEqual(before)
})
