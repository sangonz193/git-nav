import { expect, test } from "bun:test"

import { latestMutationError } from "./mutation-error"

test("shows the error of the action run last", () => {
  const failed = { error: "Permission denied", submittedAt: 1 }
  const succeeded = { error: null, submittedAt: 2 }

  expect(latestMutationError(failed, succeeded)).toBeNull()
  expect(latestMutationError({ ...succeeded, submittedAt: 0 }, failed)).toBe(
    "Permission denied",
  )
})
