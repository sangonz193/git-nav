import { expect, test } from "bun:test"
import { createDemoBackend } from "./backend"
import { fixedSeedAnchor, seedRepository } from "./seed"

test("returns pull requests in branch order using the frontend fields", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const invoke = createDemoBackend(repo)
  const result = await invoke("branch_pull_requests", {
    repoPath: repo.path,
  })
  expect(result.map(({ branch, state }) => [branch, state])).toEqual([
    ["feature/photos", "draft"],
    ["ui/compact", "merged"],
  ])
  expect(Object.keys(result[0]).sort()).toEqual([
    "branch",
    "host",
    "number",
    "remote",
    "repository",
    "state",
    "title",
    "url",
  ])
})
