import { describe, expect, test } from "bun:test"

import {
  excludedTypesPresent,
  fileTypeOptions,
  fileTypes,
  hasExcludedBroaderType,
  hasExcludedNarrowerType,
  isExcludedType,
  shownTypeOptions,
  withoutTypeAndNarrower,
} from "./diff-file-types"

describe("file types", () => {
  test("lists every suffix of the name, broadest first", () => {
    expect(fileTypes("src/diff-panel.test.tsx")).toEqual([".tsx", ".test.tsx"])
    expect(fileTypes("e2e/login.e2e.test.ts")).toEqual([
      ".ts",
      ".test.ts",
      ".e2e.test.ts",
    ])
    expect(fileTypes("Main.TS")).toEqual([".ts"])
  })

  test("caps how many dots a type spans", () => {
    expect(fileTypes("a.b.c.d.e")).toEqual([".e", ".d.e", ".c.d.e"])
  })

  test("reads a leading dot as part of the name", () => {
    expect(fileTypes(".gitignore")).toEqual([])
    expect(fileTypes("config/.eslintrc.json")).toEqual([".json"])
  })

  test("has no type for a name without one", () => {
    expect(fileTypes("Makefile")).toEqual([])
    expect(fileTypes("notes.")).toEqual([])
    expect(fileTypes("dir.d/README")).toEqual([])
  })
})

describe("excluding file types", () => {
  test("hides a file when any of its suffixes is excluded", () => {
    const excluded = new Set([".test.ts"])
    expect(isExcludedType("src/a.test.ts", excluded)).toBe(true)
    expect(isExcludedType("src/a.e2e.test.ts", excluded)).toBe(true)
    expect(isExcludedType("src/a.ts", excluded)).toBe(false)
    expect(isExcludedType("src/a.test.tsx", excluded)).toBe(false)
  })

  test("a broader exclusion covers the narrower types", () => {
    const excluded = new Set([".ts"])
    expect(hasExcludedBroaderType(".test.ts", excluded)).toBe(true)
    expect(hasExcludedBroaderType(".ts", excluded)).toBe(false)
    expect(hasExcludedBroaderType(".test.tsx", excluded)).toBe(false)
  })
})

describe("file type options", () => {
  test("nests each type under the one it narrows, most common first", () => {
    expect(
      fileTypeOptions([
        "a.ts",
        "a.test.ts",
        "b.test.ts",
        "c.tsx",
        "styles.css",
        "d.ts",
      ]),
    ).toEqual([
      { count: 4, level: 0, type: ".ts" },
      { count: 2, level: 1, type: ".test.ts" },
      { count: 1, level: 0, type: ".css" },
      { count: 1, level: 0, type: ".tsx" },
    ])
  })
})

describe("excluded types present in the paths", () => {
  test("keeps only the excluded types some path has", () => {
    expect(
      excludedTypesPresent(
        ["src/a.test.ts", "src/b.css"],
        [".e2e.test.ts", ".test.ts", ".md", ".css"],
      ),
    ).toEqual([".test.ts", ".css"])
  })

  test("finds an excluded type that is a suffix of a longer type", () => {
    expect(excludedTypesPresent(["a.e2e.test.ts"], [".test.ts"])).toEqual([
      ".test.ts",
    ])
  })
})

describe("shown type options", () => {
  const options = fileTypeOptions([
    "a.ts",
    "a.test.ts",
    "a.e2e.test.ts",
    "b.d.ts",
    "c.css",
  ])

  test("marks the types other types narrow", () => {
    expect(
      shownTypeOptions(options, new Set()).map(
        ({ hasChildren, type }) => [type, hasChildren] as const,
      ),
    ).toEqual([
      [".ts", true],
      [".test.ts", true],
      [".e2e.test.ts", false],
      [".d.ts", false],
      [".css", false],
    ])
  })

  test("hides every type under a collapsed one", () => {
    expect(
      shownTypeOptions(options, new Set([".test.ts"])).map(({ type }) => type),
    ).toEqual([".ts", ".test.ts", ".d.ts", ".css"])
    expect(
      shownTypeOptions(options, new Set([".ts", ".test.ts"])).map(
        ({ type }) => type,
      ),
    ).toEqual([".ts", ".css"])
  })
})

describe("partly hidden types", () => {
  test("a type is partly hidden when a narrower type is", () => {
    expect(hasExcludedNarrowerType(".ts", [".e2e.test.ts"])).toBe(true)
    expect(hasExcludedNarrowerType(".test.ts", [".e2e.test.ts"])).toBe(true)
    expect(hasExcludedNarrowerType(".ts", [".ts", ".tsx"])).toBe(false)
  })

  test("showing a type again shows the narrower types hidden under it", () => {
    expect(
      withoutTypeAndNarrower(
        [".test.ts", ".e2e.test.ts", ".test.tsx", ".md"],
        ".ts",
        [".test.ts", ".e2e.test.ts", ".test.tsx", ".md"],
      ),
    ).toEqual([".test.tsx", ".md"])
  })

  test("showing a type again keeps narrower exclusions absent from the diff", () => {
    expect(
      withoutTypeAndNarrower([".e2e.test.ts", ".test.ts"], ".test.ts", [
        ".test.ts",
      ]),
    ).toEqual([".e2e.test.ts"])
  })
})
