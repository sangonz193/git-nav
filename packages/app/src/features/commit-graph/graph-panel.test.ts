import { expect, test } from "bun:test"
import { fileURLToPath } from "node:url"

const renameModes = ["rename-status-first", "rename-commits-first"]

const modes = [
  "online",
  "offline",
  "browser",
  "refresh",
  "short-run-refresh",
  "click-during-refresh",
  "click-during-refresh-collapsed",
  "drag-during-refresh",
  "drag-during-refresh-shrinking",
  "chip-visibility-anchor",
  "late-upstream",
  "late-remotes",
  "default-branch-chip",
  "resize",
  "compact-toolbar",
  "touch-tap",
  "touch-drag",
  "touch-hold-narrow",
  "touch-hold-narrow-branch",
  "touch-hold-narrow-range",
  "touch-hold-wide",
  "touch-hold-wide-context-menu",
  "touch-during-scroll",
  "search-shortcut",
  "filtered",
  "linked",
  "stash",
  "menus",
  "phone-menus",
  "picker-prediction-queue",
  "moving-selection",
  "worktree",
  "repository-default",
  "branch-cleanup-selection",
  "fast-forward-preview",
  "undo",
  "undo-late",
  "undo-offline",
  "compare-picker",
  "failed-branch-lookup",
  "unfocused-polling",
  "watched-files",
  "watch-lifetime",
  "watch-renewal",
  "watch-without-graph",
  "watch-diff-only",
]

test.each([...modes, ...renameModes])(
  "renders graph refreshes and badge previews in %s mode",
  async (mode) => {
    const child = Bun.spawn(
      [
        process.execPath,
        fileURLToPath(
          new URL("./test-fixtures/graph-panel.tsx", import.meta.url),
        ),
        mode,
      ],
      {
        cwd: fileURLToPath(new URL("../../../", import.meta.url)),
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    expect({ code, stdout, stderr }).toEqual({
      code: 0,
      stdout: "",
      stderr: "",
    })
  },
)
