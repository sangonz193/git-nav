import { describe, expect, test } from "bun:test"

import {
  applyLastUsedSetting,
  lastUsedPreferencesFromSettings,
  lastUsedPreferenceSettings,
  mergeLastUsedPreferences,
} from "./last-used-preferences"

const EMPTY = { diff: {}, graph: {}, workingTree: {} }

describe("last used preferences", () => {
  test("reads each tab kind from its own client settings", () => {
    expect(
      lastUsedPreferencesFromSettings(
        {
          "git-nav.clients.desktop.diff.view.mode": "unified",
          "git-nav.clients.desktop.diff.view.ignore-whitespace": true,
          "git-nav.clients.desktop.diff.view.excluded-file-types": [".test.ts"],
          "git-nav.clients.desktop.diff.view.hide-unchanged-renames": true,
          "git-nav.clients.desktop.working-tree.view.wrap": true,
          "git-nav.clients.desktop.commit-graph.view.collapse-unmarked": false,
          "git-nav.clients.desktop.commit-graph.view.chip-kinds.tag": false,
          "git-nav.clients.browser.diff.view.wrap": true,
        },
        "desktop",
      ),
    ).toEqual({
      diff: {
        excludedFileTypes: [".test.ts"],
        hideUnchangedRenames: true,
        ignoreWhitespace: true,
        mode: "unified",
      },
      graph: { collapseUnmarked: false },
      workingTree: { wrap: true },
    })
  })

  test("ignores values a tab could not restore", () => {
    expect(
      lastUsedPreferencesFromSettings(
        {
          "git-nav.clients.desktop.diff.view.mode": "sideways",
          "git-nav.clients.desktop.diff.view.excluded-file-types": [""],
          "git-nav.clients.desktop.working-tree.view.hide-viewed": true,
          "git-nav.clients.desktop.commit-graph.view.details-expanded": "yes",
        },
        "desktop",
      ),
    ).toEqual(EMPTY)
  })

  test("writes only the fields that changed", () => {
    expect(
      lastUsedPreferenceSettings(
        { diff: { mode: "split" }, graph: { detailsExpanded: true } },
        "desktop",
      ),
    ).toEqual([
      ["git-nav.clients.desktop.diff.view.mode", "split"],
      ["git-nav.clients.desktop.commit-graph.view.details-expanded", true],
    ])
  })

  test("keeps the same value when another window repeats it", () => {
    const preferences = mergeLastUsedPreferences(EMPTY, {
      workingTree: { fileTreeOpen: false },
    })
    expect(
      applyLastUsedSetting(
        preferences,
        "desktop",
        "git-nav.clients.desktop.working-tree.view.file-tree-open",
        false,
      ),
    ).toBe(preferences)
    expect(
      applyLastUsedSetting(
        preferences,
        "desktop",
        "git-nav.clients.desktop.working-tree.view.file-tree-open",
        true,
      ),
    ).toEqual({ ...EMPTY, workingTree: { fileTreeOpen: true } })
  })
})
