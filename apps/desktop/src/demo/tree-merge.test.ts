import { expect, test } from "bun:test"
import { mergePredictionHandlers } from "./merge-prediction"
import { fixedSeedAnchor, seedRepository } from "./seed"
import { mergeText } from "./tree-merge"

test("combines separated edits and marks competing edits", () => {
  const labels: [string, string] = ["HEAD", "topic"]
  const base = "one\ntwo\nthree\nfour\n"
  expect(
    mergeText(
      base,
      "one!\ntwo\nthree\nfour\n",
      "one\ntwo\nthree\nfour!\n",
      labels,
    ),
  ).toEqual({
    text: "one!\ntwo\nthree\nfour!\n",
    conflict: false,
  })
  expect(
    mergeText(base, "one\nTWO\nthree\nfour\n", "one\n2\nthree\nfour\n", labels),
  ).toEqual({
    text: "one\n<<<<<<< HEAD\nTWO\n=======\n2\n>>>>>>> topic\nthree\nfour\n",
    conflict: true,
  })
})

test("reports an unknown merge prediction for unrelated histories", () => {
  const repo = seedRepository(fixedSeedAnchor)
  const head = repo.refs.get("refs/heads/main")!
  const unrelated = repo.storeCommit({
    ...repo.commits.get(head)!,
    parents: [],
    message: "Unrelated root\n",
  })
  expect(
    mergePredictionHandlers(repo).predict_merge_conflicts({
      repoPath: repo.path,
      source: unrelated,
      into: "main",
    }),
  ).toMatchObject({ outcome: "unknown" })
})
