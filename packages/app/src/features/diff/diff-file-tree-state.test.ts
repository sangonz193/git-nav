import { describe, expect, test } from "bun:test"

import { fileTreeRange, visibleFileTreeRows } from "./diff-file-tree-state"
import { fileTree } from "./diff-files"

function files(...paths: string[]) {
  return fileTree(
    paths.map((newPath) => ({
      oldOid: null,
      newOid: null,
      oldPath: newPath,
      newPath,
      status: "modified",
      additions: 1,
      deletions: 1,
      isBinary: false,
      splitRows: 1,
      unifiedRows: 2,
      hunkRows: 1,
    })),
  )
}

describe("visibleFileTreeRows", () => {
  test("keeps section headings and visits only expanded descendants in tree order", () => {
    const sections = [
      { key: "conflicts", content: "Conflicts" },
      { key: "staged", content: "Staged", tabbable: true },
      { key: "staged", files: files("src/pkg/a.ts", "src/b.ts", "README") },
      { key: "unstaged", content: "Unstaged", tabbable: true },
      { key: "unstaged", files: files("src/pkg/a.ts") },
    ]
    const collapsed = new Set(["tree:staged:src/pkg"])
    const rows = visibleFileTreeRows(sections, collapsed)

    expect(
      rows.map((row) => [row.key, "node" in row ? row.level : null]),
    ).toEqual([
      ["content:conflicts", null],
      ["content:staged", null],
      ["tree:staged:src", 0],
      ["tree:staged:src/pkg", 1],
      ["tree:staged:src/b.ts", 1],
      ["tree:staged:README", 0],
      ["content:unstaged", null],
      ["tree:unstaged:src", 0],
      ["tree:unstaged:src/pkg", 1],
      ["tree:unstaged:src/pkg/a.ts", 2],
    ])
    collapsed.clear()
    expect(visibleFileTreeRows(sections, collapsed)[4]?.key).toBe(
      "tree:staged:src/pkg/a.ts",
    )
  })
})

describe("fileTreeRange", () => {
  const range = { startIndex: 100, endIndex: 102, count: 7_051, overscan: 1 }

  test("keeps a bounded number of rows and both Tab entry points", () => {
    const tabStops = Array.from({ length: range.count }, (_, index) => index)
    expect(fileTreeRange(range, tabStops, -1)).toEqual([
      0, 99, 100, 101, 102, 103, 7_050,
    ])
  })

  test("retains off-screen focus and adjacent Tab destinations in document order", () => {
    expect(fileTreeRange(range, [2, 100, 298, 302, 600, 7_030], 302)).toEqual([
      2, 99, 100, 101, 102, 103, 298, 302, 600, 7_030,
    ])
  })

  test("uses just the viewport when there are no controls to focus", () => {
    expect(fileTreeRange(range, [], -1)).toEqual([99, 100, 101, 102, 103])
  })
})
