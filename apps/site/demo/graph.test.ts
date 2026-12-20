import { expect, test } from "bun:test"
import { graphHandlers, laneLayout } from "./graph"
import { resolve } from "./history"
import { fixedSeedAnchor, seedRepository } from "./seed"

test("reserves the default lane and joins both sides of a merge", () => {
  const layout = laneLayout("merge")
  const row = (sha: string, parents: string[]) =>
    layout([sha, parents, "", "", [], ""]).slice(6, 11)

  expect(row("topic", ["side"])).toEqual([1, [1], 2, [], [false, true]])
  expect(row("merge", ["first", "side"])).toEqual([
    0,
    [0, 1],
    2,
    [],
    [true, true],
  ])
  expect(row("first", ["root"])).toEqual([0, [0], 2, [0], [true, true]])
  expect(row("side", ["root"])).toEqual([1, [1], 2, [1], [true, true]])
  expect(row("root", [])).toEqual([0, [], 0, [0, 1], []])
})

test("windows the graph without changing lane positions or including stash commits", () => {
  const repository = seedRepository(fixedSeedAnchor)
  const { stream_commit_graph: stream } = graphHandlers(repository)
  const repoPath = repository.path
  const whole = stream({ repoPath })
  const window = stream({ repoPath, offset: 2, limit: 3 })
  expect(whole.batches[0]).toHaveLength(91)
  expect(whole.done.hasMore).toBe(false)
  expect(window.batches[0]).toEqual(whole.batches[0].slice(2, 5))
  expect(window.done.hasMore).toBe(true)
  expect(
    whole.batches[0].some(([sha]) => sha === repository.stashes[0].sha),
  ).toBe(false)
})

test("keeps lane zero reserved across unrelated root commits", () => {
  const layout = laneLayout("default")
  const lanes = ["first", "second", "default"].map(
    (sha) => layout([sha, [], "", "", [], ""])[6],
  )
  expect(lanes).toEqual([1, 1, 0])
})

test("walks without a reservation if the default branch is missing", () => {
  const repo = seedRepository(fixedSeedAnchor)
  repo.defaultBranch = "refs/heads/deleted"
  const graph = graphHandlers(repo)
  const { batches } = graph.stream_commit_graph({ repoPath: repo.path })
  expect(batches[0]).toEqual(
    graph.reference_picker_commits({ repoPath: repo.path }),
  )
})

test("resolves symbolic remote HEAD and decorates its published commit", () => {
  const repo = seedRepository(fixedSeedAnchor)
  const revision = (name: string) => resolve(repo, repo.path, name)
  const published = revision("origin/main")
  expect(revision("origin")).toBe(published)
  expect(revision("origin/HEAD")).toBe(published)
  expect(revision("origin/HEAD~1")).toBe(revision("origin/main~1"))
  const { batches } = graphHandlers(repo).stream_commit_graph({
    repoPath: repo.path,
  })
  expect(batches.flat().find(([sha]) => sha === published)?.[4]).toContain(
    "refs/remotes/origin/HEAD",
  )
})

test("resolves stash and heads/main relative to refs", () => {
  const repo = seedRepository(fixedSeedAnchor)
  expect(resolve(repo, repo.path, "stash")).toBe(repo.stashes[0].sha)
  expect(resolve(repo, repo.path, "heads/main")).toBe(
    repo.refs.get("refs/heads/main")!,
  )
})
