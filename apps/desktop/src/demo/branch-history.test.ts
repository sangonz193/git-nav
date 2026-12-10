import { expect, test } from "bun:test"
import { gitObject } from "./objects"
import { createDemoBackend } from "./backend"
import { fixedSeedAnchor, seedRepository } from "./seed"

test("conflicting merges abort without moving the branch or touching checkouts", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const invoke = createDemoBackend(repo)
  const repoPath = repo.path
  await invoke("stash_changes", { repoPath, includeUntracked: true })
  const worktree = repo.worktrees.get(repoPath)!
  const before = structuredClone(worktree)
  const tip = repo.refs.get(worktree.head)!
  const outcome = await invoke("merge_ref", {
    repoPath,
    source: "feature/us-units",
    into: "main",
    options: { mode: "default", message: null },
  })
  expect(outcome).toMatchObject({ outcome: "failed", files: ["src/units.ts"] })
  expect(repo.refs.get(worktree.head)).toBe(tip)
  expect(worktree).toEqual(before)
})

test("refuses to overwrite an untracked file while fast-forwarding a merge", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const invoke = createDemoBackend(repo)
  const worktree = repo.worktrees.get("/demo/fieldnotes-photos")!
  const tip = repo.refs.get(worktree.head)!
  repo.refs.set("refs/heads/saved-photos", tip)
  await invoke("reset_branch", {
    repoPath: worktree.path,
    target: "origin/main",
    branch: "feature/photos",
    mode: "hard",
    moveOnly: false,
  })
  const path = "src/photos.ts"
  const file = {
    mode: "100644" as const,
    oid: repo.store(gitObject("blob", "Untracked edits\n")),
  }
  worktree.files.set(path, file)
  const before = repo.refs.get(worktree.head)!
  const result = await invoke("merge_ref", {
    repoPath: worktree.path,
    source: "saved-photos",
    into: "feature/photos",
    options: { mode: "default", message: null },
  })
  expect(result).toMatchObject({
    outcome: "failed",
    message: expect.stringContaining("would be overwritten by merge"),
  })
  expect(repo.refs.get(worktree.head)).toBe(before)
  expect(worktree.files.get(path)).toEqual(file)
  expect(worktree.index.has(path)).toBe(false)
})
