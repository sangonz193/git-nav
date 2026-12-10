import { expect, test } from "bun:test"
import { createDemoBackend } from "./backend"
import { fixedSeedAnchor, seedRepository } from "./seed"

test("resolves annotated tags, merge parents and individual worktree HEADs", async () => {
  const repository = seedRepository(fixedSeedAnchor)
  const invoke = createDemoBackend(repository)
  const repoPath = repository.path
  const resolve = (revision: string, path = repoPath) =>
    invoke("resolve_revision", { repoPath: path, revision })
  expect(await resolve("v0.8.0")).toEqual(await resolve("origin/main"))
  expect(await resolve("main~2^2")).toEqual(await resolve("ui/compact"))
  expect(await resolve("HEAD", "/demo/fieldnotes-photos")).toEqual(
    await resolve("feature/photos"),
  )
  expect(await resolve("stash@{0}^1")).toEqual(await resolve("origin/main"))
})

test("compares a branch tip with its upstream shorthand", async () => {
  const repository = seedRepository(fixedSeedAnchor)
  const invoke = createDemoBackend(repository)
  const repoPath = repository.path
  const reference = repository.refs.get("refs/heads/feature/photos")!
  const divergence = (against: string) =>
    invoke("ref_divergence", { repoPath, reference, against })

  const expected = await divergence("origin/feature/photos")
  expect(await divergence("feature/photos@{upstream}")).toEqual(expected)
  expect(await divergence("feature/photos@{u}")).toEqual(expected)
})
