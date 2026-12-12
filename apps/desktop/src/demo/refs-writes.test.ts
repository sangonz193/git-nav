import { expect, test } from "bun:test"
import { createDemoBackend } from "./backend"
import { fixedSeedAnchor, seedRepository } from "./seed"

test("checkout protects another worktree's branch and the current dirty files", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const invoke = createDemoBackend(repo)
  const options = { detach: false, track: false, stash: false, create: null }
  await expect(
    invoke("checkout_ref", {
      repoPath: repo.path,
      reference: "feature/photos",
      options,
    }),
  ).resolves.toMatchObject({
    outcome: "failed",
    message: expect.stringContaining("/demo/fieldnotes-photos"),
  })
  const current = repo.worktrees.get(repo.path)!
  const badge = current.files.get("assets/badge.png")
  await expect(
    invoke("checkout_ref", {
      repoPath: repo.path,
      reference: "feature/gpx",
      options,
    }),
  ).resolves.toMatchObject({
    outcome: "completed",
  })
  expect(current.files.get("assets/badge.png")).toEqual(badge)
  expect(current.head).toBe("refs/heads/feature/gpx")
})

test("renames a branch into its own former namespace", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const invoke = createDemoBackend(repo)
  const tip = repo.refs.get("refs/heads/feature/gpx")!
  await expect(
    invoke("rename_branch", {
      repoPath: repo.path,
      branch: "feature/gpx",
      name: "feature/gpx/v2",
    }),
  ).resolves.toMatchObject({ outcome: "completed" })
  expect(repo.refs.get("refs/heads/feature/gpx/v2")).toBe(tip)
  expect(repo.refs.has("refs/heads/feature/gpx")).toBe(false)
})

test("strips annotation comments and rejects invalid names and overrides", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const repoPath = repo.path
  const invoke = createDemoBackend(repo)
  await invoke("create_tag", {
    repoPath,
    name: "test-tag",
    target: "HEAD",
    message: "Release\n# internal\nContinued\n",
  })
  const tag = repo.tags.get(repo.refs.get("refs/tags/test-tag")!)!
  expect(tag.message).toBe("Release\nContinued\n")
  for (const name of ["HEAD", "-invalid"]) {
    await expect(
      invoke("create_tag", { repoPath, name, target: "HEAD" }),
    ).rejects.toThrow("is not a name Git can use")
    await expect(
      invoke("create_branch", {
        repoPath,
        name,
        startPoint: "HEAD",
        options: { checkout: false, track: false },
      }),
    ).rejects.toThrow("is not a name Git can use")
  }
  await expect(
    invoke("set_repository_default_branch", {
      repoPath,
      reference: "",
    }),
  ).rejects.toThrow("Choose a local or remote-tracking branch.")
})
