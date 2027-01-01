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
    "movedOnRefs",
    "number",
    "remote",
    "repository",
    "state",
    "title",
    "url",
  ])
})

test("leaves a merged pull request behind once its branch has new commits", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const invoke = createDemoBackend(repo)
  const movedOn = async () =>
    (await invoke("branch_pull_requests", { repoPath: repo.path })).find(
      ({ branch }) => branch === "ui/compact",
    )!.movedOnRefs
  expect(await movedOn()).toEqual([])
  repo.refs.set("refs/heads/ui/compact", repo.refs.get("refs/heads/main")!)
  expect(await movedOn()).toEqual(["refs/heads/ui/compact"])
  repo.unfetchedCommits.add(
    repo.pullRequests.find(({ branch }) => branch === "ui/compact")!.headSha,
  )
  expect(await movedOn()).toEqual([])
})
