import { describe, expect, test } from "bun:test"

import { projectHue, projectInitial } from "./project-monogram"

describe("project monogram", () => {
  test("uses the first letter or digit of the name, uppercased", () => {
    expect(projectInitial("git-nav")).toBe("G")
    expect(projectInitial(".dotfiles")).toBe("D")
    expect(projectInitial("_3d-viewer")).toBe("3")
    expect(projectInitial("éclair")).toBe("É")
    expect(projectInitial("---")).toBe("?")
  })

  test("gives each project a stable hue that differs between projects", () => {
    expect(projectHue("/code/app/.git")).toBe(projectHue("/code/app/.git"))
    expect(projectHue("/code/app/.git")).not.toBe(
      projectHue("/code/other/.git"),
    )
    for (const id of ["", "/code/app/.git", "/a/very/long/path/.git"]) {
      expect(projectHue(id)).toBeGreaterThanOrEqual(0)
      expect(projectHue(id)).toBeLessThan(360)
    }
  })
})
