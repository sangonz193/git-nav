import type { ChangedFile } from "@workspace/ipc/generated/ChangedFile"
import { describe, expect, test } from "bun:test"

import {
  DiffRowCursor,
  FileDiff,
  type DiffHunksRenderer,
  type FileDiffMetadata,
} from "@pierre/diffs"
import {
  diffMetadata,
  fileTree,
  hasUnfoldedGap,
  withListedEntries,
  withLoadedEntry,
  viewPlaceholderHeight,
  type DiffEntry,
} from "./diff-files"

const loaded = (
  oldContent: string | null,
  newContent: string | null,
  ignoreWhitespace = false,
) => ({
  oldFile: {
    fileName: oldContent === null ? null : "src/index.ts",
    content: oldContent,
  },
  newFile: {
    fileName: newContent === null ? null : "src/index.ts",
    content: newContent,
  },
  ignoreWhitespace,
  stripTrailingCr: false,
})

// The rows the view lays out, with every unchanged line unfolded or none of them.
function shownRows(metadata: FileDiffMetadata | undefined, unfolded: boolean) {
  if (!metadata) {
    return []
  }
  const cursor = new DiffRowCursor({
    diff: metadata,
    diffStyle: "unified",
    expandedHunks: unfolded ? true : new Map(),
  })
  const rows: number[] = []
  while (cursor.next()) {
    rows.push(cursor.unifiedLineIndex)
  }
  return rows
}

describe("diffMetadata", () => {
  test("reads an added file against an empty old side", () => {
    const metadata = diffMetadata(loaded(null, "added\n"))

    expect(metadata?.type).toBe("new")
    expect(metadata?.additionLines).toEqual(["added\n"])
    expect(metadata?.deletionLines).toEqual([])
  })

  test("includes three context lines on either side of a change", () => {
    const lines = Array.from(
      { length: 11 },
      (_, index) => `line ${index + 1}\n`,
    )
    const metadata = diffMetadata(
      loaded(
        lines.join(""),
        lines.map((line, index) => (index === 5 ? "changed\n" : line)).join(""),
      ),
    )

    expect(metadata?.hunks).toMatchObject([
      {
        additionStart: 3,
        deletionStart: 3,
        additionCount: 7,
        deletionCount: 7,
      },
    ])
  })

  test("leaves out indentation changes when whitespace is ignored", () => {
    const indented = "one\n  two\nTHREE\n"

    expect(
      diffMetadata(loaded("one\ntwo\nthree\n", indented, true))?.hunks[0],
    ).toMatchObject({
      additionLines: 1,
      deletionLines: 1,
    })
    expect(
      diffMetadata(loaded("one\ntwo\nthree\n", indented))?.hunks[0],
    ).toMatchObject({
      additionLines: 2,
      deletionLines: 2,
    })
  })

  test("reads a working-tree file with CRLF line endings against its normalized index side", () => {
    const metadata = diffMetadata({
      ...loaded("one\ntwo\nthree\n", "one\r\nTWO\r\nthree\r\n"),
      stripTrailingCr: true,
    })

    expect(metadata?.hunks[0]).toMatchObject({
      additionLines: 1,
      deletionLines: 1,
    })
    expect(metadata?.additionLines).toEqual(["one\r\n", "TWO\r\n", "three\r\n"])
  })

  test("shows a line-ending-only change between Git revisions", () => {
    const metadata = diffMetadata(loaded("one\ntwo\n", "one\r\ntwo\r\n"))

    expect(metadata?.hunks[0]).toMatchObject({
      additionLines: 2,
      deletionLines: 2,
    })
  })

  test("unfolds every line of a diff without changes, and folds them all away by default", () => {
    for (const data of [
      loaded("one\ntwo\nthree\n", "one\ntwo\nthree\n"),
      loaded("one\ntwo\nthree\n", "one  \ntwo\n three\n", true),
    ]) {
      const metadata = diffMetadata(data)

      expect(shownRows(metadata, true)).toEqual([0, 1, 2])
      expect(shownRows(metadata, false)).toEqual([])
    }
  })
})

describe("hasUnfoldedGap", () => {
  const lines = Array.from({ length: 30 }, (_, index) => `line ${index + 1}\n`)
  const metadata = diffMetadata(
    loaded(
      lines.join(""),
      lines.map((line, index) => (index === 14 ? "changed\n" : line)).join(""),
    ),
  )

  type Unfolding = [hunk: number, direction: "up" | "down", lines: number]

  function viewWith(
    diff: FileDiffMetadata | undefined,
    unfoldings: Unfolding[],
  ) {
    const view = new FileDiff<unknown>()
    view.fileDiff = diff
    const { hunksRenderer } = view as unknown as {
      hunksRenderer: DiffHunksRenderer<unknown>
    }
    for (const [hunk, direction, lines] of unfoldings) {
      hunksRenderer.expandHunk(hunk, direction, lines)
    }
    return view
  }

  test("reads a diff with every gap folded as folded", () => {
    expect(hasUnfoldedGap(viewWith(metadata, []))).toBe(false)
  })

  test("notices lines unfolded at either end of a gap, or the whole gap", () => {
    for (const unfolding of [
      [0, "up", 1],
      [0, "down", 1],
      [0, "up", 11],
      [1, "up", 1],
    ] satisfies Unfolding[]) {
      expect(hasUnfoldedGap(viewWith(metadata, [unfolding]))).toBe(true)
    }
  })

  test("ignores an unfolding left over for a gap a reread took away", () => {
    expect(hasUnfoldedGap(viewWith(metadata, [[2, "up", 1]]))).toBe(false)
  })
})

const diff = (content: string): DiffEntry => ({
  state: "loaded",
  data: {
    oldFile: { fileName: "a.ts", content: "" },
    newFile: { fileName: "a.ts", content },
    ignoreWhitespace: false,
    stripTrailingCr: false,
  },
})

const loader = () => () => Promise.reject(new Error("unused"))

describe("withLoadedEntry", () => {
  test("keeps what is shown when the list is read again and the diff reads the same", () => {
    const scope = {}
    const load = loader()
    const loaded = {
      scope,
      entries: { a: diff("one"), b: diff("two") },
      readers: { a: load, b: load },
    }
    expect(withLoadedEntry(loaded, scope, "a", diff("one"), load)).toBe(loaded)

    const changed = withLoadedEntry(loaded, scope, "a", diff("three"), load)
    expect(changed.entries.a).toEqual(diff("three"))
    expect(changed.entries.b).toBe(loaded.entries.b)
  })

  test("records a new reader without replacing a diff that reads the same", () => {
    const scope = {}
    const previous = loader()
    const next = loader()
    const loaded = {
      scope,
      entries: { a: diff("one"), b: diff("two") },
      readers: { a: previous, b: previous },
    }
    const reread = withLoadedEntry(loaded, scope, "a", diff("one"), next)
    expect(reread.entries).toBe(loaded.entries)
    expect(reread.readers).toEqual({ a: next, b: previous })
  })

  test("starts over for a different list", () => {
    const load = loader()
    const loaded = {
      scope: {},
      entries: { a: diff("one"), b: diff("two") },
      readers: { a: load, b: load },
    }
    const next = {}
    expect(withLoadedEntry(loaded, next, "a", diff("one"), load)).toEqual({
      scope: next,
      entries: { a: diff("one") },
      readers: { a: load },
    })
  })
})

describe("withListedEntries", () => {
  const load = loader()
  const loaded = {
    scope: {},
    entries: { a: diff("one"), b: diff("two") },
    readers: { a: load, b: load },
  }

  test("drops the diffs of files that left the list", () => {
    expect(withListedEntries(loaded, new Set(["b", "c"]))).toEqual({
      scope: loaded.scope,
      entries: { b: loaded.entries.b },
      readers: { b: load },
    })
  })

  test("keeps what is shown while every file is still listed", () => {
    expect(withListedEntries(loaded, new Set(["a", "b", "c"]))).toBe(loaded)
  })
})

describe("viewPlaceholderHeight", () => {
  const file = (overrides: Partial<ChangedFile>) =>
    ({
      status: "renamed",
      oldPath: "src/old.ts",
      newPath: "src/index.ts",
      oldOid: "a".repeat(40),
      newOid: "a".repeat(40),
      additions: 0,
      deletions: 0,
      isBinary: false,
      splitRows: 0,
      unifiedRows: 0,
      hunkRows: 0,
      ...overrides,
    }) satisfies ChangedFile

  test("holds the room of a one-line notice for a file without changed lines", () => {
    const binary = viewPlaceholderHeight(file({ isBinary: true }), true)

    expect(viewPlaceholderHeight(file({}), true)).toBe(binary)
    expect(viewPlaceholderHeight(file({}), false)).toBe(binary)
    expect(
      viewPlaceholderHeight(file({ splitRows: 1, unifiedRows: 2 }), true),
    ).not.toBe(binary)
  })
})

describe("fileTree", () => {
  const changed = (path: string, additions: number, deletions: number) =>
    ({
      status: "modified",
      oldPath: path,
      newPath: path,
      oldOid: null,
      newOid: null,
      additions,
      deletions,
      isBinary: false,
      splitRows: 0,
      unifiedRows: 0,
      hunkRows: 0,
    }) satisfies ChangedFile

  test("totals the changed lines of every file under a folder", () => {
    const [src, readme] = fileTree([
      changed("src/a.ts", 3, 1),
      changed("src/lib/b.ts", 2, 4),
      changed("README.md", 5, 0),
    ])
    expect([src.path, src.additions, src.deletions]).toEqual(["src", 5, 5])
    expect([readme.path, readme.additions, readme.deletions]).toEqual([
      "README.md",
      5,
      0,
    ])
    const lib = src.children.find((node) => node.path === "src/lib")
    expect([lib?.additions, lib?.deletions]).toEqual([2, 4])
  })
})
