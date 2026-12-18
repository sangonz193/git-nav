import type { CleanupCandidate } from "@workspace/ipc/generated/CleanupCandidate"
import type { CleanupReason } from "@workspace/ipc/generated/CleanupReason"
import { describe, expect, test } from "bun:test"

import { cleanupSections } from "./cleanup-sections"

const candidate = (
  branch: string,
  reasons: CleanupReason[],
): CleanupCandidate => ({
  branch,
  missingWorktrees: [],
  reasons,
  reference: `refs/heads/${branch}`,
})

describe("cleanupSections", () => {
  test("lists a branch matching several rules once, under the first section", () => {
    const sections = cleanupSections([
      candidate("both", ["squashMergedPullRequest", "mergedIntoDefaultBranch"]),
      candidate("merged", ["mergedIntoDefaultBranch"]),
      candidate("squashed", [
        "mergedIntoDefaultBranch",
        "squashedIntoDefaultBranch",
      ]),
    ])

    expect(
      sections.map(({ candidates, reason }) => [
        reason,
        candidates.map(({ branch }) => branch),
      ]),
    ).toEqual([
      ["squashMergedPullRequest", ["both"]],
      ["mergedIntoDefaultBranch", ["merged", "squashed"]],
    ])
  })
})
