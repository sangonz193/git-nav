import { nextIdentity } from "./mutations"
import { expect, test } from "bun:test"
import { fixedSeedAnchor, seedRepository } from "./seed"

test("anchors the latest commit and keeps the recent sequence in order", () => {
  const anchor = fixedSeedAnchor + 30 * 86_400
  const repo = seedRepository(anchor, 12 * 3600)
  const baseline = seedRepository(fixedSeedAnchor)
  const latest = repo.commits.get(
    repo.remoteRefs.get("origin")!.get("refs/heads/team/gpx-notes")!,
  )!
  const timestamps = [...repo.commits.values()].map(
    ({ committer }) => committer.timestamp,
  )
  expect(latest.committer.timestamp).toBe(anchor)
  expect(repo.clock).toBe(anchor)
  expect(anchor - timestamps[0]).toBeGreaterThan(40 * 86_400)
  expect(timestamps.slice(-10).map((timestamp) => timestamp - anchor)).toEqual(
    [...baseline.commits.values()]
      .slice(-10)
      .map(({ committer }) => committer.timestamp - fixedSeedAnchor),
  )
  expect(baseline.refs.get("refs/heads/main")).toBe(
    "2463d9f0fdc02391f9f9caae868c40988bd2e98e",
  )
})

test("browser writes catch up to wall time and keep increasing between actions", () => {
  const repo = seedRepository(fixedSeedAnchor)
  let now = fixedSeedAnchor + 1_200
  repo.wallClock = () => now

  expect(nextIdentity(repo).timestamp).toBe(now)
  expect(nextIdentity(repo).timestamp).toBe(now + 1)
  now -= 60
  expect(nextIdentity(repo).timestamp).toBe(fixedSeedAnchor + 1_202)
  expect(nextIdentity(seedRepository(fixedSeedAnchor)).timestamp).toBe(
    fixedSeedAnchor + 1,
  )
})
