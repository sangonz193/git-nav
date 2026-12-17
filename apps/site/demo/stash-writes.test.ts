import assert from "node:assert/strict"
import { expect, test } from "bun:test"
import { createDemoBackend } from "./backend"
import { gitObject } from "./objects"
import { fixedSeedAnchor, seedRepository } from "./seed"

test("set-aside checkout restores dirty files and stale stash selectors are refused", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const repoPath = repo.path
  const invoke = createDemoBackend(repo)
  const read = () => invoke("stash_list", { repoPath })
  const [old] = await read()
  await invoke("stash_changes", {
    repoPath,
    message: "Save changes",
    includeUntracked: true,
  })
  await expect(
    invoke("stash_action", { repoPath, ...old, action: "drop" }),
  ).rejects.toThrow("The stash list changed.")
  const [entry] = await read()
  await invoke("stash_action", { repoPath, ...entry, action: "pop" })
  await expect(
    invoke("checkout_ref", {
      repoPath,
      reference: "feature/gpx",
      options: { create: null, detach: false, track: false, stash: true },
    }),
  ).resolves.toMatchObject({ outcome: "completed" })
  expect(await read()).toEqual([old])
  expect(repo.worktrees.get(repoPath)!.files.has("notes.md")).toBe(true)
})

test("leaves the index, files and stash intact when a set-aside switch is invalid", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const repoPath = repo.path
  const invoke = createDemoBackend(repo)
  const worktree = repo.worktrees.get(repoPath)!
  const before = structuredClone(worktree)
  const stashes = structuredClone(repo.stashes)
  const options = { create: "main", detach: false, track: true, stash: true }
  await expect(
    invoke("checkout_ref", { repoPath, reference: "origin/main", options }),
  ).resolves.toMatchObject({ outcome: "failed" })
  await expect(
    invoke("checkout_ref", {
      repoPath,
      reference: "origin/main",
      options: { ...options, create: "-invalid" },
    }),
  ).rejects.toThrow("is not a name Git can use")
  expect(worktree).toEqual(before)
  expect(repo.stashes).toEqual(stashes)
})

test("leaves an existing stash alone during a clean set-aside switch", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const repoPath = repo.path
  const invoke = createDemoBackend(repo)
  const worktree = repo.worktrees.get(repoPath)!
  const files = repo.commits.get(repo.refs.get(worktree.head)!)!.files
  worktree.index = new Map(files)
  worktree.files = new Map(files)
  const stashes = structuredClone(repo.stashes)
  await expect(
    invoke("checkout_ref", {
      repoPath,
      reference: "feature/gpx",
      options: { create: null, detach: false, track: false, stash: true },
    }),
  ).resolves.toMatchObject({ outcome: "completed" })
  expect(repo.stashes).toEqual(stashes)
  expect(worktree.files).toEqual(worktree.index)
})

test("lists a stash conflict once in the worktree comparison", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const repoPath = repo.path
  const invoke = createDemoBackend(repo)
  const worktree = repo.worktrees.get(repoPath)!
  const path = "src/units.ts"
  const edit = (contents: string) => ({
    mode: "100644" as const,
    oid: repo.store(gitObject("blob", contents)),
  })
  const first = edit("A stashed note.\n")
  worktree.files.set(path, first)
  await invoke("stash_changes", { repoPath, includeUntracked: true })
  const second = edit("A different note.\n")
  worktree.index.set(path, second)
  worktree.files.set(path, second)
  const { sha, name } = repo.stashes[0]
  await expect(
    invoke("stash_action", { repoPath, sha, name, action: "pop" }),
  ).resolves.toMatchObject({ outcome: "failed", files: [path] })

  const comparison = await invoke("compare_refs", {
    repoPath,
    baseRef: "HEAD",
    headRef: ":worktree",
    mergeBase: false,
    ignoreWhitespace: false,
  })
  assert("files" in comparison)
  expect(
    comparison.files.filter(
      ({ oldPath, newPath }) => oldPath === path || newPath === path,
    ),
  ).toEqual([expect.objectContaining({ status: "modified", newPath: path })])
})
