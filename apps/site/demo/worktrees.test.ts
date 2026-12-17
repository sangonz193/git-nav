import assert from "node:assert/strict"
import { expect, test } from "bun:test"
import { WORKTREE_REF } from "@workspace/app/lib/repository-constants"
import { createDemoBackend } from "./backend"
import { fingerprint } from "./fingerprint"
import { gitObject } from "./objects"
import { fixedSeedAnchor, seedRepository } from "./seed"
import { worktreeHandlers } from "./worktrees"

const repository = seedRepository(fixedSeedAnchor)
const invoke = createDemoBackend(repository)
const repoPath = repository.path

test("distinguishes staged renames, binary edits and untracked files", async () => {
  const tree = await invoke("working_tree", { repoPath })
  expect(tree.staged.find((file) => file.status === "renamed")).toMatchObject({
    oldPath: "docs/guide.md",
    newPath: "docs/trail-guide.md",
    additions: 0,
  })
  expect(
    tree.unstaged.map(({ newPath, newOid, isBinary }) => [
      newPath,
      newOid,
      isBinary,
    ]),
  ).toEqual([
    ["assets/badge.png", null, true],
    ["notes.md", null, false],
  ])
  const combined = await invoke("compare_refs", {
    repoPath,
    baseRef: "HEAD",
    headRef: WORKTREE_REF,
    mergeBase: false,
    ignoreWhitespace: false,
  })
  assert("files" in combined)
  expect(combined.files.map(({ newPath }) => newPath)).toEqual([
    "README.md",
    "assets/badge.png",
    "docs/trail-guide.md",
    "notes.md",
  ])
})

test("fingerprints Git's index bytes and detects same-size working edits", () => {
  expect(fingerprint("abc")).toBe("5378393838603134665")
  const repo = seedRepository(fixedSeedAnchor)
  const { working_tree_fingerprint } = worktreeHandlers(repo)
  const before = working_tree_fingerprint({ repoPath })
  const files = repo.worktrees.get(repoPath)!.files
  files.set("notes.md", {
    mode: "100644",
    oid: repo.store(gitObject("blob", "Try the ridge loop after rain.\n")),
  })
  expect(working_tree_fingerprint({ repoPath })).not.toBe(before)
})

test("labels a detached worktree as Detached HEAD", () => {
  const repo = seedRepository(fixedSeedAnchor)
  const worktree = repo.worktrees.get(repo.path)!
  worktree.head = repo.refs.get(worktree.head)!
  const [status] = worktreeHandlers(repo).worktree_status({
    repoPath: repo.path,
    worktreePaths: [repo.path],
  })
  expect(status).toMatchObject({ branch: "Detached HEAD", isDetached: true })
})

test("changes the repository fingerprint when extra graph revisions change", () => {
  const repo = seedRepository(fixedSeedAnchor)
  const { repository_fingerprint } = worktreeHandlers(repo)
  const read = () => repository_fingerprint({ repoPath: repo.path })
  const worktree = repo.worktrees.get("/demo/fieldnotes-photos")!
  worktree.head = repo.refs.get(worktree.head)!
  const beforeMove = read()
  worktree.head = repo.refs.get("refs/heads/main")!
  const afterMove = read()
  expect(afterMove).not.toBe(beforeMove)

  repo.stashes.push({
    ...repo.stashes[0]!,
    name: "stash@{1}",
    base: repo.refs.get("refs/heads/feature/gpx")!,
  })
  expect(read()).not.toBe(afterMove)
})
