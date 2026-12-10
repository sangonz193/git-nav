import { expect, test } from "bun:test"
import { createDemoBackend } from "./backend"
import { fixedSeedAnchor, seedRepository } from "./seed"

test("staging invalidates stale commits and amend preserves the parent and author", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const repoPath = repo.path
  const invoke = createDemoBackend(repo)
  const read = () => invoke("working_tree", { repoPath })
  const initial = await read()
  await invoke("stage_files", { repoPath, paths: ["notes.md"] })
  await expect(
    invoke("commit_changes", {
      ...initial,
      repoPath,
      amend: false,
      message: "Document the trail",
    }),
  ).rejects.toThrow("The working tree changed.")
  await invoke("commit_changes", {
    ...(await read()),
    repoPath,
    amend: false,
    message: "Document the trail",
  })
  const created = await read()
  const original = repo.commits.get(created.headSha!)!
  await invoke("commit_changes", {
    ...created,
    repoPath,
    amend: true,
    message: "\n  \n  Document the river loop  \n\n  Add trail notes.   \n",
  })
  const amended = repo.commits.get((await read()).headSha!)!
  expect(amended.message).toBe(
    "  Document the river loop\n\n  Add trail notes.\n",
  )
  expect(amended.parents).toEqual(original.parents)
  expect(amended.author).toEqual(original.author)
  expect(amended.committer.timestamp).toBe(original.committer.timestamp + 1)
})
