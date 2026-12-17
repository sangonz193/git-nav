import { expect, test } from "bun:test"

import capability from "./src-tauri/capabilities/default.json"

test("grants destroy permission to every window that can register the repository close handler", () => {
  expect(capability.windows).toContain("main")
  expect(capability.windows).toContain("window-*")
  expect(capability.permissions).toContain("core:window:allow-destroy")
  expect(capability.permissions).toContain("core:window:allow-set-title")
})
