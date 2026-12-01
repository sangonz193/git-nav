import { describe, expect, test } from "bun:test"

import { rankCandidates, type PickerCandidate } from "./ref-picker-search"

function candidate(
  name: string,
  extra: Partial<PickerCandidate> = {},
): PickerCandidate {
  return { key: name, kind: "branch", name, onSelect: () => {}, ...extra }
}

function names(candidates: PickerCandidate[], query: string, limit?: number) {
  return rankCandidates(candidates, query, limit).hits.map((hit) => hit.name)
}

describe("rankCandidates", () => {
  const candidates = [
    candidate("feature/login"),
    candidate("origin/main", {
      hiddenUntilSearched: true,
      kind: "remote",
      pinned: 1,
    }),
    candidate("fix/main-menu"),
    candidate("stack-base", { pinned: 0 }),
    candidate("v1.0.0", { hiddenUntilSearched: true, kind: "tag" }),
    candidate("main"),
  ]

  test("offers the pinned picks first and keeps searched-only refs out until asked for", () => {
    expect(names(candidates, "")).toEqual([
      "stack-base",
      "origin/main",
      "feature/login",
      "fix/main-menu",
      "main",
    ])
  })

  test("ranks an exact name, then a prefix, then a word start, then anything containing the text", () => {
    expect(names(candidates, "main")).toEqual([
      "main",
      "origin/main",
      "fix/main-menu",
    ])
    expect(names(candidates, "in")).toEqual([
      "origin/main",
      "feature/login",
      "fix/main-menu",
      "main",
    ])
  })

  test("finds a searched-only ref once its name is typed", () => {
    expect(names(candidates, "v1")).toEqual(["v1.0.0"])
  })

  test("counts what the limit leaves out", () => {
    expect(rankCandidates(candidates, "", 2)).toMatchObject({ more: 3 })
  })
})
