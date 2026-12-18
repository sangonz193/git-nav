import type { ChangedFile } from "@workspace/ipc/generated/ChangedFile"
import type { Comparison } from "@workspace/ipc/generated/Comparison"
import { describe, expect, test } from "bun:test"

import { IMAGE_PREVIEW_LIMIT, WORKTREE_REF } from "@workspace/ipc/constants"
import { workingTreeFileKey } from "../working-tree/working-tree-state"
import {
  carriedFolds,
  carriedKeys,
  changedFilesLabel,
  fileIdentity,
  fileKey,
  formatBytes,
  initialDiffLayout,
  isFoldedFile,
  isImagePath,
  isSameComparison,
  isSvgPath,
  isUnchangedRename,
  isViewedFile,
  markLineBreaks,
  movedPath,
  NARROW_DIFF_PANEL_WIDTH,
  persistedDiffPanelParams,
  sameMarks,
  savedDiffFilePath,
  svgContent,
  toggledDiffFileTree,
} from "./diff-panel-state"

const file = (overrides: Partial<ChangedFile> = {}) => ({
  status: "modified",
  oldPath: "src/index.ts",
  newPath: "src/index.ts",
  oldOid: "a".repeat(40),
  newOid: "b".repeat(40),
  additions: 1,
  deletions: 1,
  isBinary: false,
  splitRows: 2,
  unifiedRows: 2,
  hunkRows: 1,
  ...overrides,
})

describe("savedDiffFilePath", () => {
  const first = file()
  const second = file({ newPath: "src/second.ts" })
  const files = [first, second]
  const saved = "src/last.ts"

  test("saves the visible file and reopens at the start for the first file", () => {
    expect(savedDiffFilePath(files, fileKey(second), null, saved)).toBe(
      second.newPath,
    )
    expect(savedDiffFilePath(files, fileKey(first), null, saved)).toBeNull()
  })

  test("keeps the restored file before and after the top file is reported", () => {
    expect(savedDiffFilePath([], fileKey(first), saved, saved)).toBe(saved)
    expect(savedDiffFilePath(files, fileKey(first), saved, saved)).toBe(saved)
  })

  test("keeps the saved file when a hidden tab has no active file", () => {
    expect(savedDiffFilePath(files, null, null, saved)).toBe(saved)
  })

  const staged = { ...first, area: "staged" } as const
  const unstaged = { ...first, area: "unstaged" } as const
  const workingTreeFiles = [staged, unstaged]

  test("distinguishes staged and unstaged keys for the same path", () => {
    expect(
      savedDiffFilePath(
        workingTreeFiles,
        workingTreeFileKey(unstaged),
        null,
        saved,
        workingTreeFileKey,
      ),
    ).toBe(unstaged.newPath)
    expect(
      savedDiffFilePath(
        workingTreeFiles,
        workingTreeFileKey(staged),
        null,
        saved,
        workingTreeFileKey,
      ),
    ).toBeNull()
  })

  test("keeps the restored path when the top staged file is reported before restore", () => {
    expect(
      savedDiffFilePath(
        workingTreeFiles,
        workingTreeFileKey(staged),
        saved,
        saved,
        workingTreeFileKey,
      ),
    ).toBe(saved)
  })
})

describe("formatBytes", () => {
  test("formats unit boundaries", () => {
    expect(formatBytes(0)).toBe("0 B")
    expect(formatBytes(1023)).toBe("1023 B")
    expect(formatBytes(1024)).toBe("1.0 KB")
    expect(formatBytes(1.5 * 1024 * 1024)).toBe("1.5 MB")
  })
})

describe("isImagePath", () => {
  test("recognizes supported image extensions", () => {
    expect(isImagePath("images/preview.png")).toBe(true)
    expect(isImagePath("src/index.ts")).toBe(false)
    expect(isImagePath("images/preview.JPEG")).toBe(true)
    expect(isImagePath("LICENSE")).toBe(false)
    expect(isImagePath("svg")).toBe(false)
    expect(isImagePath(".png")).toBe(false)
  })
})

describe("isSvgPath", () => {
  test("recognizes SVG extensions", () => {
    expect(isSvgPath("images/preview.SVG")).toBe(true)
    expect(isSvgPath("images/preview.png")).toBe(false)
    expect(isSvgPath(".svg")).toBe(false)
  })
})

describe("svgContent", () => {
  test("encodes SVG source as a data URL", () => {
    const source = "<svg>é</svg>"

    expect(svgContent(null)).toBeNull()
    expect(svgContent(source)).toEqual({
      size: new TextEncoder().encode(source).length,
      image: "data:image/svg+xml;charset=utf-8,%3Csvg%3E%C3%A9%3C%2Fsvg%3E",
      dimensions: null,
    })
  })

  test("does not encode SVG source larger than the preview limit", () => {
    const source = "a".repeat(IMAGE_PREVIEW_LIMIT + 1)

    expect(svgContent(source)).toEqual({
      size: IMAGE_PREVIEW_LIMIT + 1,
      image: null,
      dimensions: null,
    })
  })
})

describe("initialDiffLayout", () => {
  test("uses the main pane for diff defaults while retaining a desktop sidebar", () => {
    for (const [width, mainWidth] of [
      [800, 519],
      [700, 419],
      [1000, 719],
    ]) {
      expect(initialDiffLayout(width, {}, mainWidth)).toEqual({
        fileTreeOpen: true,
        mode: "unified",
        wrap: mainWidth < NARROW_DIFF_PANEL_WIDTH,
      })
    }
    expect(initialDiffLayout(1200, {}, 919)).toEqual({
      fileTreeOpen: true,
      mode: "split",
      wrap: false,
    })
    expect(
      initialDiffLayout(1000, { mode: "split", wrap: false }, 519),
    ).toEqual({
      fileTreeOpen: true,
      mode: "split",
      wrap: false,
    })
  })

  test("uses explicit preferences without treating responsive state as one", () => {
    expect(
      initialDiffLayout(500, { fileTreeOpen: true, mode: "split" }),
    ).toEqual({ fileTreeOpen: false, mode: "split", wrap: true })
    expect(
      initialDiffLayout(700, { fileTreeOpen: false, mode: "unified" }),
    ).toEqual({ fileTreeOpen: false, mode: "unified", wrap: false })
    expect(
      initialDiffLayout(700, { fileTreeOpen: true, mode: "unified" }),
    ).toEqual({ fileTreeOpen: true, mode: "unified", wrap: false })
    expect(initialDiffLayout(1000, { wrap: true })).toEqual({
      fileTreeOpen: true,
      mode: "split",
      wrap: true,
    })
    expect(initialDiffLayout(500, { wrap: false })).toEqual({
      fileTreeOpen: false,
      mode: "unified",
      wrap: false,
    })
  })

  test("derives every unpreferred layout value from the current width", () => {
    expect(initialDiffLayout(NARROW_DIFF_PANEL_WIDTH - 1, {})).toEqual({
      fileTreeOpen: false,
      mode: "unified",
      wrap: true,
    })
    expect(initialDiffLayout(NARROW_DIFF_PANEL_WIDTH, {})).toEqual({
      fileTreeOpen: true,
      mode: "unified",
      wrap: false,
    })
    expect(initialDiffLayout(1000, {})).toEqual({
      fileTreeOpen: true,
      mode: "split",
      wrap: false,
    })
  })
})

describe("toggledDiffFileTree", () => {
  test("does not turn a transient narrow drawer state into a preference", () => {
    const preferences = { fileTreeOpen: true, mode: "unified" as const }

    expect(toggledDiffFileTree(true, true, preferences)).toEqual({
      fileTreeOpen: false,
      preferences,
    })
    expect(toggledDiffFileTree(false, true, {})).toEqual({
      fileTreeOpen: true,
      preferences: {},
    })
  })

  test("persists an explicit file tree toggle on a wide panel", () => {
    expect(toggledDiffFileTree(true, false, { mode: "split" })).toEqual({
      fileTreeOpen: false,
      preferences: { fileTreeOpen: false, mode: "split" },
    })
  })
})

describe("isViewedFile", () => {
  test("holds a mark only while the file is still the patch it was read at", () => {
    const viewed = new Map([["src/index.ts", fileIdentity(file(), "feature")]])
    expect(isViewedFile(file(), "feature", viewed)).toBe(true)
    expect(
      isViewedFile(file({ newOid: "c".repeat(40) }), "feature", viewed),
    ).toBe(false)
    expect(
      isViewedFile(file({ newPath: "src/other.ts" }), "feature", viewed),
    ).toBe(false)
  })

  test("drops a mark when the base moves under a head that has not", () => {
    const viewed = new Map([["src/index.ts", fileIdentity(file(), "feature")]])
    expect(
      isViewedFile(file({ oldOid: "c".repeat(40) }), "feature", viewed),
    ).toBe(false)
  })

  test("drops a mark when the same blobs stop being the entry that was read", () => {
    const renamed = file({ status: "renamed", oldPath: "src/old.ts" })
    const viewed = new Map([["src/index.ts", fileIdentity(renamed, "feature")]])
    expect(isViewedFile(renamed, "feature", viewed)).toBe(true)
    expect(isViewedFile(file(), "feature", viewed)).toBe(false)
  })

  test("reads a deleted file at the blob it was deleted from", () => {
    const deleted = file({ newPath: null, newOid: null })
    expect(
      isViewedFile(
        deleted,
        "feature",
        new Map([["src/index.ts", fileIdentity(deleted, "feature")]]),
      ),
    ).toBe(true)
  })

  test("keeps a working tree mark only in memory", () => {
    expect(
      isViewedFile(
        file({ newOid: null }),
        WORKTREE_REF,
        new Map([["src/index.ts", ""]]),
      ),
    ).toBe(true)
    expect(
      isViewedFile(
        file({ newOid: null }),
        WORKTREE_REF,
        new Map([["src/index.ts", "a".repeat(40)]]),
      ),
    ).toBe(false)
  })

  test("never carries a mark for a file with no blob behind it", () => {
    expect(
      isViewedFile(file({ oldOid: null, newOid: null }), "feature", new Map()),
    ).toBe(false)
  })
})

describe("isFoldedFile", () => {
  test("folds a file once it has been read", () => {
    const read = new Map([["src/index.ts", fileIdentity(file(), "feature")]])
    expect(isFoldedFile(file(), "feature", read, new Map(), "key")).toBe(true)
    expect(isFoldedFile(file(), "feature", new Map(), new Map(), "key")).toBe(
      false,
    )
  })

  test("lets a fold set by hand answer the mark either way", () => {
    const read = new Map([["src/index.ts", fileIdentity(file(), "feature")]])
    expect(
      isFoldedFile(file(), "feature", read, new Map([["key", false]]), "key"),
    ).toBe(false)
    expect(
      isFoldedFile(
        file(),
        "feature",
        new Map(),
        new Map([["key", true]]),
        "key",
      ),
    ).toBe(true)
  })

  test("holds a fold set by hand when the marks arrive after it", () => {
    const read = new Map([["src/index.ts", fileIdentity(file(), "feature")]])
    const folded = new Map([["key", true]])
    expect(isFoldedFile(file(), "feature", new Map(), folded, "key")).toBe(true)
    expect(isFoldedFile(file(), "feature", read, folded, "key")).toBe(true)
  })

  test("holds a fold set by hand across the comparison being read again", () => {
    const reread = carriedFolds(new Map([["key", true]]), ["key"])
    expect(isFoldedFile(file(), "feature", new Map(), reread, "key")).toBe(true)
  })
})

describe("carriedFolds", () => {
  test("a comparison read again keeps the folds of the files it still lists", () => {
    const folds = new Map([
      ["folded", true],
      ["opened", false],
      ["gone", true],
    ])
    expect(carriedFolds(folds, ["folded", "opened", "added"])).toEqual(
      new Map([
        ["folded", true],
        ["opened", false],
      ]),
    )
  })

  test("hands back the same folds when every folded file is still listed", () => {
    const folds = new Map([["folded", true]])
    expect(carriedFolds(folds, ["folded", "added"])).toBe(folds)
  })
})

describe("carriedKeys", () => {
  test("keeps the keys still listed and hands back the same set when none left", () => {
    const held = new Set(["kept", "gone"])
    expect(carriedKeys(held, ["kept"])).toEqual(new Set(["kept"]))
    expect(carriedKeys(held, ["kept", "gone", "added"])).toBe(held)
  })
})

describe("sameMarks", () => {
  test("compares the files marked and the identity each was marked at", () => {
    const marks = new Map([["a.ts", "1"]])
    expect(sameMarks(marks, new Map([["a.ts", "1"]]))).toBe(true)
    expect(sameMarks(marks, new Map([["a.ts", "2"]]))).toBe(false)
    expect(sameMarks(marks, new Map())).toBe(false)
  })
})

describe("isSameComparison", () => {
  const file = {
    status: "modified",
    oldPath: "app.tsx",
    newPath: "app.tsx",
    oldOid: "a".repeat(40),
    newOid: "b".repeat(40),
    additions: 1,
    deletions: 1,
    isBinary: false,
    splitRows: 2,
    unifiedRows: 2,
    hunkRows: 1,
  } satisfies ChangedFile
  const shown = {
    baseSha: "c".repeat(40),
    headSha: "d".repeat(40),
    files: [file],
  } satisfies Comparison

  test("keeps a comparison read again with the same commits and files", () => {
    expect(isSameComparison(shown, { ...shown, files: [{ ...file }] })).toBe(
      true,
    )
  })

  test("replaces a comparison whose files changed under the same commits", () => {
    expect(
      isSameComparison(shown, {
        ...shown,
        files: [{ ...file, isBinary: true, additions: 0, deletions: 0 }],
      }),
    ).toBe(false)
    expect(isSameComparison(shown, { ...shown, files: [] })).toBe(false)
  })

  test("replaces a comparison at other commits or against the working tree", () => {
    expect(isSameComparison(shown, { ...shown, headSha: "e".repeat(40) })).toBe(
      false,
    )
    expect(
      isSameComparison(
        { ...shown, headSha: WORKTREE_REF },
        { ...shown, headSha: WORKTREE_REF },
      ),
    ).toBe(false)
  })
})

describe("changedFilesLabel", () => {
  test("names the comparison, and what is shown of it only when they differ", () => {
    expect(changedFilesLabel(8, 8)).toBe("8 files")
    expect(changedFilesLabel(1, 1)).toBe("1 file")
    expect(changedFilesLabel(0, 0)).toBe("0 files")
    expect(changedFilesLabel(3, 8)).toBe("3 of 8 files")
    expect(changedFilesLabel(0, 8)).toBe("0 of 8 files")
  })
})

describe("persistedDiffPanelParams", () => {
  const repository = { name: "git-nav", path: "/projects/git-nav" }
  const refs = {
    base: "a".repeat(40),
    baseLabel: "Base subject",
    head: "b".repeat(40),
    headLabel: "Stash changes",
    mergeBase: false,
  }

  test("keeps labels and only explicit user preferences", () => {
    expect(
      persistedDiffPanelParams(repository, refs, "src/index.ts", {
        fileTreeOpen: true,
        mode: "split",
      }),
    ).toEqual({
      ...repository,
      baseRef: refs.base,
      baseLabel: "Base subject",
      headRef: refs.head,
      headLabel: "Stash changes",
      mergeBase: false,
      selectedFilePath: "src/index.ts",
      userPreferences: { fileTreeOpen: true, mode: "split" },
    })
  })

  test("cannot promote a width-derived layout into a preference", () => {
    expect(persistedDiffPanelParams(repository, refs, null, {})).toEqual({
      ...repository,
      baseRef: refs.base,
      baseLabel: "Base subject",
      headRef: refs.head,
      headLabel: "Stash changes",
      mergeBase: false,
      selectedFilePath: null,
      userPreferences: undefined,
    })
  })
})

describe("markLineBreaks", () => {
  test("shows each line break as a visible mark and keeps repeated spaces", () => {
    expect(markLineBreaks("report  draft\nfinal.md")).toBe(
      "report  draft↵final.md",
    )
    expect(markLineBreaks("a\r\nb\rc")).toBe("a↵b↵c")
  })

  test("leaves a path without line breaks unchanged", () => {
    expect(markLineBreaks("report  draft.md")).toBe("report  draft.md")
  })
})

describe("movedPath", () => {
  const moved = (oldPath: string | null, newPath: string | null) =>
    movedPath(
      file({
        status: "renamed",
        oldPath,
        newPath,
        oldOid: null,
        newOid: null,
        additions: 0,
        deletions: 0,
        splitRows: 0,
        unifiedRows: 0,
        hunkRows: 0,
      }),
    )

  test("keeps the shared folders out of a renamed file", () => {
    expect(moved("supabase/tests/old.sql", "supabase/tests/new.sql")).toEqual({
      prefix: "supabase/tests/",
      from: "old.sql",
      to: "new.sql",
      suffix: "",
    })
  })

  test("keeps the shared file name out of a moved file", () => {
    expect(moved("src/a/b/index.ts", "src/c/index.ts")).toEqual({
      prefix: "src/",
      from: "a/b",
      to: "c",
      suffix: "/index.ts",
    })
    expect(moved("src/index.ts", "lib/src/index.ts")).toEqual({
      prefix: "",
      from: "src",
      to: "lib/src",
      suffix: "/index.ts",
    })
  })

  test("does not split folder or file names", () => {
    expect(moved("src/button.ts", "src/icon-button.ts")).toEqual({
      prefix: "src/",
      from: "button.ts",
      to: "icon-button.ts",
      suffix: "",
    })
    expect(moved("a/index.ts", "a/b/index.ts")).toEqual({
      prefix: "a/",
      from: "index.ts",
      to: "b/index.ts",
      suffix: "",
    })
  })

  test("leaves files that kept their path", () => {
    expect(moved("src/index.ts", "src/index.ts")).toBeNull()
    expect(moved(null, "src/index.ts")).toBeNull()
    expect(moved("src/index.ts", null)).toBeNull()
  })
})

describe("isUnchangedRename", () => {
  const renamed = (overrides: Partial<ChangedFile>) =>
    file({ status: "renamed", oldPath: "src/old.ts", ...overrides })

  test("matches a rename whose content is the same", () => {
    expect(isUnchangedRename(renamed({ newOid: "a".repeat(40) }))).toBe(true)
    expect(
      isUnchangedRename(renamed({ isBinary: true, newOid: "a".repeat(40) })),
    ).toBe(true)
    expect(isUnchangedRename(file({ newOid: "a".repeat(40) }))).toBe(false)
  })

  test("leaves a rename whose content changed, even with no changed lines", () => {
    expect(isUnchangedRename(renamed({ additions: 0, deletions: 0 }))).toBe(
      false,
    )
  })

  test("leaves a rename whose content is unknown", () => {
    expect(isUnchangedRename(renamed({ oldOid: null, newOid: null }))).toBe(
      false,
    )
  })
})
