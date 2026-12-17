import { expect, test } from "bun:test"

import { autoFetchSetting } from "./constants"

test("auto-fetch settings are scoped to the shared repository ID", () => {
  expect(autoFetchSetting("/first/.git")).toBe("sync.autoFetch:/first/.git")
  expect(autoFetchSetting("/first/.git")).not.toBe(
    autoFetchSetting("/second/.git"),
  )
})
