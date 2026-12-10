import { expect, test } from "bun:test"
import { createDemoBackend } from "./backend"
import { fixedSeedAnchor, seedRepository } from "./seed"

test("fetch discovers the independent origin tip and pull updates a tracking branch", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const invoke = createDemoBackend(repo)
  const repoPath = repo.path
  const old = repo.refs.get("refs/remotes/origin/feature/gpx")
  const next = repo.remoteRefs.get("origin")!.get("refs/heads/feature/gpx")
  expect(next).not.toBe(old)
  await invoke("refresh_repository", { repoPath, reason: "manual" })
  expect(repo.refs.get("refs/remotes/origin/feature/gpx")).toBe(next!)
  await invoke("pull_branch", { repoPath, branch: "feature/gpx" })
  expect(repo.refs.get("refs/heads/feature/gpx")).toBe(next!)
})

const gpx = "refs/heads/feature/gpx"
const tracking = "refs/remotes/origin/feature/gpx"
const push = {
  remote: "origin",
  force: true,
  setUpstream: false,
  delete: false,
}
const checkout = { create: null, detach: false, track: false, stash: false }

test("force push refuses a stale lease even when the remote can fast-forward", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const invoke = createDemoBackend(repo)
  const remote = repo.remoteRefs.get("origin")!
  const current = remote.get(gpx)!
  repo.setRefTip(
    gpx,
    repo.storeCommit({
      ...repo.commits.get(current)!,
      parents: [current],
      message: "Local GPX follow-up\n",
    }),
  )
  await expect(
    invoke("push_ref", {
      repoPath: repo.path,
      reference: gpx,
      options: push,
    }),
  ).resolves.toMatchObject({
    outcome: "failed",
    message: expect.stringContaining("stale info"),
  })
  expect(remote.get(gpx)).toBe(current)
})

test("force push requires that the branch contained the fetched remote tip", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const repoPath = repo.path
  const invoke = createDemoBackend(repo)
  const remote = repo.remoteRefs.get("origin")!
  const local = repo.refs.get(gpx)!
  const current = remote.get(gpx)!
  await invoke("refresh_repository", { repoPath, reason: "manual" })
  expect(repo.refs.get(tracking)).toBe(current)
  await expect(
    invoke("push_ref", { repoPath, reference: gpx, options: push }),
  ).resolves.toMatchObject({
    outcome: "failed",
    message: expect.stringContaining("remote ref updated since checkout"),
  })

  await invoke("pull_branch", { repoPath, branch: "feature/gpx" })
  await invoke("reset_branch", {
    repoPath,
    target: local,
    mode: "hard",
    branch: "feature/gpx",
    moveOnly: false,
  })
  expect(repo.previousTips.get(gpx)?.has(current)).toBe(true)
  await expect(
    invoke("push_ref", { repoPath, reference: gpx, options: push }),
  ).resolves.toMatchObject({ outcome: "completed" })
  expect(remote.get(gpx)).toBe(local)
})

test("pushes a tag without creating a tracking branch", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const invoke = createDemoBackend(repo)
  const tag = "refs/tags/v0.8.0"
  await expect(
    invoke("push_ref", {
      repoPath: repo.path,
      reference: tag,
      options: { ...push, force: false },
    }),
  ).resolves.toMatchObject({ outcome: "completed" })
  expect(repo.remoteRefs.get("origin")!.get(tag)).toBe(repo.refs.get(tag)!)
  expect(repo.refs.has("refs/remotes/origin/v0.8.0")).toBe(false)
})

test("pull updates a checked-out branch and refuses to merge an unmerged index", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const repoPath = repo.path
  const invoke = createDemoBackend(repo)
  const path = "src/gpx.ts"
  await expect(
    invoke("checkout_ref", {
      repoPath,
      reference: "feature/gpx",
      options: checkout,
    }),
  ).resolves.toMatchObject({ outcome: "completed" })
  const worktree = repo.worktrees.get(repoPath)!
  const current = repo.remoteRefs.get("origin")!.get(gpx)!
  const old = repo.refs.get(gpx)!
  const pull = () => invoke("pull_branch", { repoPath, branch: "feature/gpx" })
  const blocked = {
    outcome: "failed",
    message: expect.stringContaining("you have unmerged files"),
  }
  const entry = worktree.index.get(path)!
  worktree.index.delete(path)
  worktree.conflicts = new Map([[path, { ours: entry }]])
  await expect(pull()).resolves.toMatchObject(blocked)
  expect(repo.refs.get(gpx)).toBe(old)
  worktree.index.set(path, entry)
  worktree.conflicts.clear()
  await expect(pull()).resolves.toMatchObject({ outcome: "completed" })
  const incoming = repo.commits.get(current)!.files.get(path)!
  expect(repo.refs.get(gpx)).toBe(current)
  expect(worktree.index.get(path)).toEqual(incoming)
  expect(worktree.files.get(path)).toEqual(incoming)
  worktree.index.delete(path)
  worktree.conflicts.set(path, { ours: incoming })
  await expect(pull()).resolves.toMatchObject(blocked)
  expect(worktree.conflicts.has(path)).toBe(true)
})

test("deleting a ref clears its previous tips when cleaning up or undoing creation", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const repoPath = repo.path
  const invoke = createDemoBackend(repo)
  const clean = repo.refs.get(gpx)!
  const remoteTip = repo.remoteRefs.get("origin")!.get(gpx)!
  repo.setRefTip(gpx, remoteTip)
  repo.setRefTip(gpx, clean)
  await expect(
    invoke("delete_squashed_branches", {
      repoPath,
      references: [gpx],
      options: {
        deleteMergedPullRequestBranches: false,
        deleteMergedBranches: false,
        deleteSquashMergedBranches: true,
        includeRemoteBranches: false,
      },
    }),
  ).resolves.toMatchObject({ deleted: ["feature/gpx"] })
  expect(repo.previousTips.has(gpx)).toBe(false)

  repo.refs.set(gpx, remoteTip)
  repo.setRefTip(gpx, clean)
  await invoke("undo_ref_updates", {
    repoPath,
    updates: [{ reference: gpx, before: "", after: clean }],
  })
  expect(repo.refs.has(gpx)).toBe(false)
  expect(repo.previousTips.has(gpx)).toBe(false)
})
