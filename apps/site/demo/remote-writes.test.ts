import assert from "node:assert/strict"
import { expect, test } from "bun:test"
import { createDemoBackend } from "./backend"
import { gitObject } from "./objects"
import { fixedSeedAnchor, seedRepository } from "./seed"

test("every seeded branch with an enabled push can be pushed or published", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const invoke = createDemoBackend(repo)
  const repoPath = repo.path
  const sync = await invoke("branch_sync", { repoPath })
  expect(
    sync.map(({ branch, ahead, behind }) => [branch, ahead, behind]),
  ).toEqual([
    ["feature/gpx", 1, 0],
    ["feature/photos", 1, 0],
    ["feature/us-units", 0, 0],
    ["main", 1, 0],
    ["release/spring", 0, 0],
    ["ui/compact", 0, 0],
  ])
  for (const { branch, upstream, isGone, ahead, behind } of sync) {
    if (upstream && !isGone && ahead === 0 && behind === 0) continue
    const reference = `refs/heads/${branch}`
    const result = await invoke("push_ref", {
      repoPath,
      reference,
      options: {
        remote: "origin",
        force: false,
        setUpstream: !upstream || isGone,
        delete: false,
      },
    })
    expect(result.outcome).toBe("completed")
    expect(repo.remoteRefs.get("origin")!.get(reference)).toBe(
      repo.refs.get(reference)!,
    )
  }
})

test("fetch discovers the teammate branch and pull advances a branch tracking it", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const invoke = createDemoBackend(repo)
  const repoPath = repo.path
  const remoteBranch = "refs/remotes/origin/team/gpx-notes"
  const next = repo.remoteRefs.get("origin")!.get("refs/heads/team/gpx-notes")!
  const previous = repo.refs.get("refs/remotes/origin/feature/gpx")
  assert(previous)
  expect(repo.refs.has(remoteBranch)).toBe(false)
  await invoke("refresh_repository", { repoPath, reason: "manual" })
  expect(repo.refs.get(remoteBranch)).toBe(next)
  expect(repo.refs.get("refs/remotes/origin/feature/gpx")).toBe(previous)
  await invoke("create_branch", {
    repoPath,
    name: "review/gpx-notes",
    startPoint: remoteBranch,
    options: { checkout: false, track: true },
  })
  await invoke("reset_branch", {
    repoPath,
    branch: "review/gpx-notes",
    target: previous,
    mode: "hard",
    moveOnly: true,
  })
  await invoke("pull_branch", { repoPath, branch: "review/gpx-notes" })
  expect(repo.refs.get("refs/heads/review/gpx-notes")).toBe(next)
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

function advanceRemoteGpx(repo: ReturnType<typeof seedRepository>) {
  const parent = repo.refs.get(gpx)!
  const base = repo.commits.get(parent)!
  const oid = repo.store(
    gitObject("blob", "export const includeTrailName = true\n"),
  )
  const files = new Map(base.files)
  files.set("src/gpx.ts", { mode: "100644", oid })
  const tip = repo.storeCommit({
    ...base,
    parents: [parent],
    files,
    message: "Remote GPX follow-up\n",
  })
  repo.remoteRefs.get("origin")!.set(gpx, tip)
  return tip
}

test("force push refuses a stale lease even when the remote can fast-forward", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const invoke = createDemoBackend(repo)
  const remote = repo.remoteRefs.get("origin")!
  const current = advanceRemoteGpx(repo)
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
  const current = advanceRemoteGpx(repo)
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
  const current = advanceRemoteGpx(repo)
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
