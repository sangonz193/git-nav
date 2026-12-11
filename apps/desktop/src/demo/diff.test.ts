import assert from "node:assert/strict"
import { expect, test } from "bun:test"
import {
  EMPTY_TREE_REF,
  INDEX_REF,
  WORKTREE_REF,
} from "../lib/repository-constants"
import { imageUrl, invoke } from "./backend"
import { repository } from "./seed"

const repoPath = repository.path

test("compares HEAD with working changes and untracked files", async () => {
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

test("serves both sides of a changed PNG", async () => {
  const diff = await invoke("diff_file", {
    repoPath,
    baseSha: INDEX_REF,
    headSha: WORKTREE_REF,
    oldPath: "assets/badge.png",
    newPath: "assets/badge.png",
    isBinary: true,
  })
  expect(diff.oldBinary).toMatchObject({ width: 24, height: 24 })
  expect(diff.newBinary).toMatchObject({ width: 24, height: 24 })
  const oldUrl = imageUrl(diff.oldBinary!.imageToken!)
  const newUrl = imageUrl(diff.newBinary!.imageToken!)
  expect(oldUrl).not.toBe(newUrl)
  expect((await fetch(newUrl)).headers.get("content-type")).toBe("image/png")
})

test("compares symbolic remote HEAD and reports only missing ref names", async () => {
  const compare = (headRef: string) =>
    invoke("compare_refs", {
      repoPath,
      baseRef: "origin/main",
      headRef,
      mergeBase: false,
      ignoreWhitespace: false,
    })

  expect(await compare("origin/HEAD")).toEqual(await compare("origin/main"))
  expect(await compare("missing@branch")).toEqual({
    missingRef: "missing@branch",
  })
  await expect(compare("missing@{u}")).rejects.toThrow(
    "Needed a single revision",
  )
})

test("does not count a hunk header for an added file", async () => {
  const comparison = await invoke("compare_refs", {
    repoPath,
    baseRef: EMPTY_TREE_REF,
    headRef: "HEAD",
    mergeBase: false,
    ignoreWhitespace: false,
  })
  assert("files" in comparison)
  expect(
    comparison.files.find(({ newPath }) => newPath === "README.md"),
  ).toMatchObject({ status: "added", hunkRows: 0 })
})
