import type { JsonValue } from "@workspace/ipc/generated/serde_json/JsonValue"
import type {
  DiffPanelUserPreferences,
  GraphPanelUserPreferences,
  WorkingTreePanelUserPreferences,
} from "./panel-params"

import {
  DIFF_PREFERENCE_CHECKS,
  isBoolean,
  WORKING_TREE_PREFERENCE_CHECKS,
} from "./repository-layout"
import { createSettingsStore, loadSettings } from "./settings"

export type LastUsedPreferences = {
  diff: DiffPanelUserPreferences
  graph: Pick<GraphPanelUserPreferences, "collapseUnmarked" | "detailsExpanded">
  workingTree: WorkingTreePanelUserPreferences
}

export type LastUsedPreferencesChange = {
  [Group in keyof LastUsedPreferences]?: LastUsedPreferences[Group]
}

type Group = keyof LastUsedPreferences

const GROUPS = {
  diff: { prefix: "diff.view", checks: DIFF_PREFERENCE_CHECKS },
  graph: {
    prefix: "commit-graph.view",
    checks: {
      collapseUnmarked: isBoolean,
      detailsExpanded: isBoolean,
    } satisfies Record<keyof LastUsedPreferences["graph"], unknown>,
  },
  workingTree: {
    prefix: "working-tree.view",
    checks: WORKING_TREE_PREFERENCE_CHECKS,
  },
} satisfies Record<
  Group,
  { prefix: string; checks: Record<string, (value: unknown) => boolean> }
>

const GROUP_NAMES = Object.keys(GROUPS) as Group[]

const EMPTY_LAST_USED_PREFERENCES: LastUsedPreferences = {
  diff: {},
  graph: {},
  workingTree: {},
}

function settingKey(clientId: string, group: Group, field: string) {
  const name = field.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
  return `git-nav.clients.${clientId}.${GROUPS[group].prefix}.${name}`
}

export function applyLastUsedSetting(
  preferences: LastUsedPreferences,
  clientId: string,
  key: string,
  value: unknown,
) {
  for (const group of GROUP_NAMES) {
    for (const [field, check] of Object.entries(GROUPS[group].checks)) {
      if (settingKey(clientId, group, field) !== key) {
        continue
      }
      const current: Record<string, unknown> = preferences[group]
      if (!check(value) || current[field] === value) {
        return preferences
      }
      return { ...preferences, [group]: { ...current, [field]: value } }
    }
  }
  return preferences
}

export function lastUsedPreferencesFromSettings(
  settings: Record<string, unknown>,
  clientId: string,
) {
  let preferences = EMPTY_LAST_USED_PREFERENCES
  for (const [key, value] of Object.entries(settings)) {
    preferences = applyLastUsedSetting(preferences, clientId, key, value)
  }
  return preferences
}

export function lastUsedPreferenceSettings(
  change: LastUsedPreferencesChange,
  clientId: string,
) {
  return GROUP_NAMES.flatMap((group) =>
    Object.entries(change[group] ?? {})
      .filter(([, value]) => value !== undefined)
      .map<[string, JsonValue]>(([field, value]) => [
        settingKey(clientId, group, field),
        value,
      ]),
  )
}

export function mergeLastUsedPreferences(
  preferences: LastUsedPreferences,
  change: LastUsedPreferencesChange,
) {
  return {
    diff: { ...preferences.diff, ...change.diff },
    graph: { ...preferences.graph, ...change.graph },
    workingTree: { ...preferences.workingTree, ...change.workingTree },
  }
}

const lastUsedPreferencesStore = createSettingsStore({
  apply: applyLastUsedSetting,
  changes: lastUsedPreferenceSettings,
  load: async (clientId) =>
    lastUsedPreferencesFromSettings(
      await loadSettings().catch(() => ({})),
      clientId,
    ),
  saveErrorMessage: "Could not save view settings.",
  syncErrorMessage: "Could not synchronize view settings.",
  update: mergeLastUsedPreferences,
})

export function useLastUsedPreferences() {
  return lastUsedPreferencesStore.useSettings()
}
