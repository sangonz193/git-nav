import type { PullRequestState } from "@workspace/ipc/generated/PullRequestState"
import type { BranchPullRequest } from "@workspace/ipc/generated/BranchPullRequest"
import type { BranchSync } from "@workspace/ipc/generated/BranchSync"
import type { StashEntry } from "@workspace/ipc/generated/StashEntry"
import type { CleanupOptions } from "@workspace/ipc/generated/CleanupOptions"
import { isDemo } from "@/lib/ipc"
import { createSettingsStore, loadSettings, saveSetting } from "@/lib/settings"

import {
  detachedWorktrees,
  displayRefs,
  isCurrentCheckout,
  parseRef,
  rowChips,
  startsLane,
  type Commit,
  type DisplayRef,
  type RowChip,
  type RowWorktree,
} from "./commit-graph"

export type ChipKind = "branch" | "remote" | "stash" | "tag"
export type ViewConfig = {
  chipKinds: Record<ChipKind, boolean>
  cleanOptions: CleanupOptions
}
export type ViewConfigChange = {
  chipKinds?: Partial<Record<ChipKind, boolean>>
  cleanOptions?: Partial<CleanupOptions>
}

export const CHIP_KINDS: ChipKind[] = ["branch", "remote", "tag", "stash"]

export type UpstreamFilter = "any" | "tracked" | "gone" | "none"
export type PullRequestFilter = "any" | "linked" | "none"
export type BranchFilters = {
  pullRequest: PullRequestFilter
  pullRequestStates: Record<PullRequestState, boolean>
  upstream: UpstreamFilter
}

export const UPSTREAM_FILTERS: { label: string; value: UpstreamFilter }[] = [
  { label: "Any", value: "any" },
  { label: "Tracked", value: "tracked" },
  { label: "Gone", value: "gone" },
  { label: "None", value: "none" },
]
export const PULL_REQUEST_FILTERS: {
  label: string
  value: PullRequestFilter
}[] = [
  { label: "Any", value: "any" },
  { label: "Linked", value: "linked" },
  { label: "None", value: "none" },
]
export const PULL_REQUEST_STATES: PullRequestState[] = [
  "open",
  "draft",
  "merged",
  "closed",
]
export const DEFAULT_BRANCH_FILTERS: BranchFilters = {
  pullRequest: "any",
  pullRequestStates: { open: true, draft: true, merged: true, closed: true },
  upstream: "any",
}

export function activeFilterCount(filters: BranchFilters) {
  return (
    (filters.upstream === "any" ? 0 : 1) +
    (filters.pullRequest === "any" ? 0 : 1)
  )
}

export function describeBranchFilters(filters: BranchFilters) {
  const parts: string[] = []
  if (filters.upstream !== "any") {
    const label = UPSTREAM_FILTERS.find(
      (option) => option.value === filters.upstream,
    )!.label
    parts.push(`Upstream ${label.toLowerCase()}`)
  }
  if (filters.pullRequest === "none") {
    parts.push("No pull request")
  } else if (filters.pullRequest === "linked") {
    const states = PULL_REQUEST_STATES.filter(
      (state) => filters.pullRequestStates[state],
    )
    parts.push(
      states.length === PULL_REQUEST_STATES.length ?
        "Pull request linked"
      : `Pull request ${states.join(", ") || "in no state"}`,
    )
  }
  return parts.join(" · ")
}

export function branchFiltersKey(filters: BranchFilters) {
  return [
    filters.upstream,
    filters.pullRequest,
    PULL_REQUEST_STATES.filter((state) => filters.pullRequestStates[state]),
  ].join(":")
}

// Upstream pairing can suppress a remote chip even with filters off.
export function branchFilterMetadataKey(
  filters: BranchFilters,
  branchSync: Map<string, BranchSync>,
  pullRequests: Map<string, BranchPullRequest[]>,
) {
  return JSON.stringify([
    [...branchSync]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([branch, sync]) => [branch, sync.upstream, sync.isGone]),
    filters.pullRequest === "any" ?
      []
    : [...pullRequests]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([ref, requests]) => [
          ref,
          // Untracked branches can inherit a PR when remote URLs agree.
          requests.map(({ state, movedOnRefs, url }) => [
            state,
            url,
            movedOnRefs,
          ]),
        ]),
  ])
}
export const CHIP_KIND_LABELS: Record<ChipKind, string> = {
  branch: "Local branches",
  remote: "Remote branches",
  stash: "Stashes",
  tag: "Tags",
}

export const DEFAULT_VIEW_CONFIG: ViewConfig = {
  chipKinds: { branch: true, remote: true, stash: true, tag: true },
  cleanOptions: {
    deleteMergedPullRequestBranches: true,
    deleteMergedBranches: false,
    deleteSquashMergedBranches: false,
    includeRemoteBranches: false,
  },
}

const LEGACY_VIEW_CONFIG_KEY = "git-nav.commit-graph.view"
const SEARCH_LIMIT = 12

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function booleanOr(value: unknown, fallback: boolean) {
  return typeof value === "boolean" ? value : fallback
}

function parsedViewConfig(stored: unknown): ViewConfig | null {
  try {
    const value = typeof stored === "string" ? JSON.parse(stored) : stored
    if (!isObject(value)) {
      return null
    }
    const chipKinds = isObject(value.chipKinds) ? value.chipKinds : {}
    const cleanOptions = isObject(value.cleanOptions) ? value.cleanOptions : {}
    return {
      chipKinds: {
        branch: booleanOr(
          chipKinds.branch,
          DEFAULT_VIEW_CONFIG.chipKinds.branch,
        ),
        remote: booleanOr(
          chipKinds.remote,
          DEFAULT_VIEW_CONFIG.chipKinds.remote,
        ),
        stash: booleanOr(chipKinds.stash, DEFAULT_VIEW_CONFIG.chipKinds.stash),
        tag: booleanOr(chipKinds.tag, DEFAULT_VIEW_CONFIG.chipKinds.tag),
      },
      cleanOptions: {
        deleteMergedPullRequestBranches: booleanOr(
          cleanOptions.deleteMergedPullRequestBranches,
          DEFAULT_VIEW_CONFIG.cleanOptions.deleteMergedPullRequestBranches,
        ),
        deleteMergedBranches: booleanOr(
          cleanOptions.deleteMergedBranches,
          DEFAULT_VIEW_CONFIG.cleanOptions.deleteMergedBranches,
        ),
        deleteSquashMergedBranches: booleanOr(
          cleanOptions.deleteSquashMergedBranches,
          DEFAULT_VIEW_CONFIG.cleanOptions.deleteSquashMergedBranches,
        ),
        includeRemoteBranches: booleanOr(
          cleanOptions.includeRemoteBranches,
          DEFAULT_VIEW_CONFIG.cleanOptions.includeRemoteBranches,
        ),
      },
    }
  } catch {
    return null
  }
}

export function viewConfigSettingKeys(clientId: string) {
  const prefix = `git-nav.clients.${clientId}.commit-graph.view`
  return {
    chipKinds: {
      branch: `${prefix}.chip-kinds.branch`,
      remote: `${prefix}.chip-kinds.remote`,
      stash: `${prefix}.chip-kinds.stash`,
      tag: `${prefix}.chip-kinds.tag`,
    },
    cleanOptions: {
      deleteMergedPullRequestBranches: `${prefix}.clean-options.delete-merged-pull-request-branches`,
      deleteMergedBranches: `${prefix}.clean-options.delete-merged-branches`,
      deleteSquashMergedBranches: `${prefix}.clean-options.delete-squash-merged-branches`,
      includeRemoteBranches: `${prefix}.clean-options.include-remote-branches`,
    },
  }
}

function viewConfigSettings(
  config: ViewConfig,
  clientId: string,
): [string, boolean][] {
  const keys = viewConfigSettingKeys(clientId)
  return [
    [keys.chipKinds.branch, config.chipKinds.branch],
    [keys.chipKinds.remote, config.chipKinds.remote],
    [keys.chipKinds.stash, config.chipKinds.stash],
    [keys.chipKinds.tag, config.chipKinds.tag],
    [
      keys.cleanOptions.deleteMergedPullRequestBranches,
      config.cleanOptions.deleteMergedPullRequestBranches,
    ],
    [
      keys.cleanOptions.deleteMergedBranches,
      config.cleanOptions.deleteMergedBranches,
    ],
    [
      keys.cleanOptions.deleteSquashMergedBranches,
      config.cleanOptions.deleteSquashMergedBranches,
    ],
    [
      keys.cleanOptions.includeRemoteBranches,
      config.cleanOptions.includeRemoteBranches,
    ],
  ]
}

function viewConfigFromSettings(
  settings: Record<string, unknown>,
  clientId: string,
  fallback: ViewConfig,
) {
  const keys = viewConfigSettingKeys(clientId)
  return {
    chipKinds: {
      branch: booleanOr(
        settings[keys.chipKinds.branch],
        fallback.chipKinds.branch,
      ),
      remote: booleanOr(
        settings[keys.chipKinds.remote],
        fallback.chipKinds.remote,
      ),
      stash: booleanOr(
        settings[keys.chipKinds.stash],
        fallback.chipKinds.stash,
      ),
      tag: booleanOr(settings[keys.chipKinds.tag], fallback.chipKinds.tag),
    },
    cleanOptions: {
      deleteMergedPullRequestBranches: booleanOr(
        settings[keys.cleanOptions.deleteMergedPullRequestBranches],
        fallback.cleanOptions.deleteMergedPullRequestBranches,
      ),
      deleteMergedBranches: booleanOr(
        settings[keys.cleanOptions.deleteMergedBranches],
        fallback.cleanOptions.deleteMergedBranches,
      ),
      deleteSquashMergedBranches: booleanOr(
        settings[keys.cleanOptions.deleteSquashMergedBranches],
        fallback.cleanOptions.deleteSquashMergedBranches,
      ),
      includeRemoteBranches: booleanOr(
        settings[keys.cleanOptions.includeRemoteBranches],
        fallback.cleanOptions.includeRemoteBranches,
      ),
    },
  }
}

function mergeViewConfig(
  config: ViewConfig,
  change: ViewConfigChange,
): ViewConfig {
  return {
    ...config,
    ...change,
    chipKinds: { ...config.chipKinds, ...change.chipKinds },
    cleanOptions: { ...config.cleanOptions, ...change.cleanOptions },
  }
}

export function applyViewConfigSetting(
  config: ViewConfig,
  clientId: string,
  key: string,
  value: unknown,
) {
  if (typeof value !== "boolean") {
    return config
  }
  const current = viewConfigSettings(config, clientId).find(
    ([settingKey]) => settingKey === key,
  )
  if (!current || current[1] === value) {
    return config
  }
  return viewConfigFromSettings({ [key]: value }, clientId, config)
}

export async function loadViewConfig(
  settings: () => Promise<Record<string, unknown>>,
  setSetting: (key: string, value: boolean) => Promise<unknown>,
  local: string | null,
  clientId: string,
  removeLocal: () => void = () => undefined,
  onSaveError: (error: unknown) => void = () => undefined,
) {
  const legacy = parsedViewConfig(local)
  try {
    const stored = await settings()
    const config = viewConfigFromSettings(
      stored,
      clientId,
      legacy ?? DEFAULT_VIEW_CONFIG,
    )
    if (!legacy) {
      return config
    }
    let failed = false
    for (const [key, value] of viewConfigSettings(legacy, clientId)) {
      if (typeof stored[key] === "boolean") {
        continue
      }
      try {
        await setSetting(key, value)
      } catch (error) {
        failed = true
        onSaveError(error)
      }
    }
    if (!failed) {
      removeLocal()
    }
    return config
  } catch {
    return legacy ?? DEFAULT_VIEW_CONFIG
  }
}

function legacyViewConfig() {
  try {
    return localStorage.getItem(LEGACY_VIEW_CONFIG_KEY)
  } catch {
    return null
  }
}

function removeLegacyViewConfig() {
  try {
    localStorage.removeItem(LEGACY_VIEW_CONFIG_KEY)
  } catch {
    return
  }
}

function viewConfigChanges(change: ViewConfigChange, clientId: string) {
  const keys = viewConfigSettingKeys(clientId)
  const changedSettings: [string, boolean][] = []
  for (const [kind, value] of Object.entries(change.chipKinds ?? {})) {
    if (typeof value === "boolean") {
      changedSettings.push([keys.chipKinds[kind as ChipKind], value])
    }
  }
  for (const [option, value] of Object.entries(change.cleanOptions ?? {})) {
    if (typeof value === "boolean") {
      changedSettings.push([
        keys.cleanOptions[option as keyof CleanupOptions],
        value,
      ])
    }
  }
  return changedSettings
}

const viewConfigSettingsStore = createSettingsStore({
  apply: applyViewConfigSetting,
  changes: viewConfigChanges,
  load: (clientId, onSaveError) =>
    loadViewConfig(
      loadSettings,
      saveSetting,
      isDemo ? null : legacyViewConfig(),
      clientId,
      removeLegacyViewConfig,
      onSaveError,
    ),
  saveErrorMessage: "Could not save graph settings.",
  syncErrorMessage: "Could not synchronize graph settings.",
  update: mergeViewConfig,
})

export function useViewConfig() {
  return viewConfigSettingsStore.useSettings()
}

export type ChipContext = {
  branchSync: Map<string, BranchSync>
  chipKinds: Record<ChipKind, boolean>
  defaultBranch: string | null
  filters: BranchFilters
  pullRequests: Map<string, BranchPullRequest[]>
  remotes: string[] | undefined
  stashesByBase: Map<string, StashEntry[]>
  worktreesByHead: Map<string, RowWorktree[]>
}

// The checkout and its worktrees are where the graph is navigated from, so hiding a kind never hides those.
function isPinnedChip(chip: RowChip) {
  if (chip.kind === "worktree") {
    return true
  }
  return (
    chip.kind !== "stash" &&
    (chip.ref.checkedOut || chip.ref.worktrees.length > 0)
  )
}

// Only a local branch has an upstream to ask about, so a remote ref answers every upstream filter but "any"
// by leaving.
function matchesUpstream(ref: DisplayRef, filter: UpstreamFilter) {
  if (filter === "any") {
    return true
  }
  if (ref.kind !== "branch") {
    return false
  }
  const upstream = ref.sync?.upstream ?? null
  if (filter === "none") {
    return upstream === null
  }
  if (filter === "gone") {
    return ref.sync?.isGone === true
  }
  return upstream !== null && !ref.sync?.isGone
}

function matchesPullRequest(ref: DisplayRef, filters: BranchFilters) {
  if (filters.pullRequest === "any") {
    return true
  }
  if (filters.pullRequest === "none") {
    return ref.pullRequests.length === 0
  }
  return ref.pullRequests.some(
    (request) => filters.pullRequestStates[request.state],
  )
}

function matchesFilters(chip: RowChip, filters: BranchFilters) {
  if (chip.kind !== "branch" && chip.kind !== "remote") {
    return true
  }
  return (
    matchesUpstream(chip.ref, filters.upstream) &&
    matchesPullRequest(chip.ref, filters)
  )
}

export function commitChips(
  commit: Commit,
  {
    branchSync,
    chipKinds,
    defaultBranch,
    filters,
    pullRequests,
    remotes,
    stashesByBase,
    worktreesByHead,
  }: ChipContext,
) {
  const worktrees = worktreesByHead.get(commit.hash) ?? []
  const refs = displayRefs(commit.refs, {
    branchSync,
    defaultBranch,
    pullRequests,
    remotes,
    worktrees,
  })
  const chips = rowChips(
    refs,
    stashesByBase.get(commit.hash),
    detachedWorktrees(refs, worktrees),
  )
  return chips.filter(
    (chip) =>
      chip.kind === "worktree" ||
      isPinnedChip(chip) ||
      (chipKinds[chip.kind] && matchesFilters(chip, filters)),
  )
}

// A row is worth its own place when something points at it. Most commits carry nothing at all, which is the
// cheap answer, and the rest are answered by the chips the row would actually draw so that collapsing and
// drawing never disagree.
export function isMarkedCommit(commit: Commit, context: ChipContext) {
  return isCurrentCheckout(commit.refs) || hasChips(commit, context)
}

export function hasChips(commit: Commit, context: ChipContext) {
  if (
    commit.refs.length === 0 &&
    !context.stashesByBase.has(commit.hash) &&
    !context.worktreesByHead.has(commit.hash)
  ) {
    return false
  }
  return commitChips(commit, context).length > 0
}

// A revealed run keeps a row of its own above its commits, so the run can be folded again from where it was
// opened. That row carries the count and shares its index with the commit under it.
// A branch line can open or end on a commit folded into a run, so the run carries that join for the lines
// on either side of it to meet at. `opens` tells which end of the join is the branch, which it is drawn in.
// A folded merge's edge is unpushed with the merge, not with either line it joins, so `merge` names that commit.
export type LaneJoin = {
  from: number
  merge?: number
  opens: boolean
  to: number
}
export type GraphRow = {
  folded?: number
  hidden: number
  index: number
  joins?: LaneJoin[]
  lanes: number
  revealed?: number
}
export type GraphRows = {
  hasRevealedRuns: boolean
  revealedRow: number | null
  rows: GraphRow[]
}

// Beyond the width a graph can show there is nothing left to draw, so the mask stops at the bits a number holds.
function activeLaneMask(activeLanes: boolean[]) {
  let mask = 0
  for (let lane = 0; lane < activeLanes.length && lane < 31; lane += 1) {
    if (activeLanes[lane]) {
      mask |= 1 << lane
    }
  }
  return mask
}

function closeRun(rows: GraphRow[], commits: Commit[]) {
  const run = rows[rows.length - 1]
  if (!run || run.hidden === 0) {
    return
  }
  const first = run.index
  const last = run.index + run.hidden - 1
  const above = first > 0 ? commits[first - 1].activeLanes : []
  const below = commits[last].activeLanes
  let folded = 0
  const originLanes = new Map<number, number>()
  const origins = new Map(
    above.flatMap((active, lane) => {
      const origin = { lane, opened: false }
      return active ? [[lane, origin] as const] : []
    }),
  )
  for (let index = first; index <= last; index += 1) {
    const commit = commits[index]
    if (commit.lane < 31) {
      folded |= 1 << commit.lane
    }
    // A line that starts inside the run has no origin, so the commit continues whichever incoming line has one.
    const origin = commit.incomingLanes
      .map((lane) => origins.get(lane))
      .find(Boolean)
    for (const lane of commit.incomingLanes) {
      if (lane !== commit.lane) {
        origins.delete(lane)
      }
    }
    if (origin) {
      origins.set(commit.lane, origin)
      originLanes.set(index, origin.lane)
    } else {
      origins.delete(commit.lane)
    }
    for (const lane of commit.parentLanes) {
      if (lane !== commit.lane && startsLane(commits, index, lane)) {
        if (origin) {
          origins.set(lane, { lane: origin.lane, opened: true })
        } else {
          origins.delete(lane)
        }
      }
    }
    if (commit.parentLanes.length === 0) {
      origins.delete(commit.lane)
    }
  }
  const destinations = new Map(
    below.flatMap((active, lane) => {
      const destination = { lane, closed: false }
      return active ? [[lane, destination] as const] : []
    }),
  )
  const merges: LaneJoin[] = []
  for (let index = last; index >= first; index -= 1) {
    const commit = commits[index]
    const originLane = originLanes.get(index)
    for (const lane of commit.parentLanes) {
      if (lane === commit.lane) {
        continue
      }
      if (startsLane(commits, index, lane)) {
        destinations.delete(lane)
        continue
      }
      const merged = destinations.get(lane)?.lane
      // A merged line that rejoins the merge's own line inside the run leaves nothing for a curve to join.
      if (
        originLane !== undefined &&
        merged !== undefined &&
        merged !== originLane
      ) {
        merges.push({ from: originLane, merge: index, opens: true, to: merged })
      }
    }
    // A line that ends inside the run has no destination, so the commit continues into whichever line it
    // merged that has one.
    const destination = commit.parentLanes
      .map((lane) => destinations.get(lane))
      .find(Boolean)
    for (const lane of commit.incomingLanes) {
      if (lane !== commit.lane || !destinations.has(lane)) {
        if (destination) {
          destinations.set(lane, { lane: destination.lane, closed: true })
        } else {
          destinations.delete(lane)
        }
      }
    }
    if (!commit.incomingLanes.includes(commit.lane)) {
      destinations.delete(commit.lane)
    }
  }
  const joins = [
    ...[...destinations].flatMap(([lane, destination]) =>
      above[lane] && destination.closed ?
        [{ from: lane, opens: false, to: destination.lane }]
      : [],
    ),
    ...[...origins].flatMap(([lane, origin]) =>
      below[lane] && origin.opened ?
        [{ from: origin.lane, opens: true, to: lane }]
      : [],
    ),
  ]
  // A merge whose own line ends inside the run is already drawn by that line's closing join.
  for (const merge of merges) {
    if (!joins.some(({ from, to }) => from === merge.from && to === merge.to)) {
      joins.push(merge)
    }
  }
  // A lane crosses the run only when the line it carries below the run is the one it carried above it, so a
  // line that ends inside the run is not drawn as one with whichever line takes its lane over.
  const lanes = activeLaneMask(
    below.map((_, lane) => {
      const origin = origins.get(lane)
      return origin?.lane === lane && !origin.opened
    }),
  )
  rows[rows.length - 1] = {
    ...run,
    folded,
    ...(joins.length > 0 ? { joins } : {}),
    lanes,
  }
}

// Commits arrive in batches, so the rows already built are kept and only the new tail is scanned. A run at the
// end is reopened rather than carried over, since the commits that follow may still belong to it.
export function appendGraphRows(
  previous: GraphRows | null,
  commits: Commit[],
  isMarked: (commit: Commit) => boolean,
  isRevealed: (hash: string) => boolean,
): GraphRows {
  const rows = previous ? previous.rows.slice() : []
  // A reopened run holds no revealed commit, or it would not have been a run, so what the earlier batches
  // found revealed stands.
  let hasRevealedRuns = previous?.hasRevealedRuns ?? false
  let revealedRow = previous?.revealedRow ?? null
  let index = 0
  const last = rows[rows.length - 1]
  if (last && last.hidden > 0) {
    rows.pop()
    index = last.index
    revealedRow = null
  } else if (last) {
    index = last.index + 1
  }

  for (; index < commits.length; index += 1) {
    const commit = commits[index]
    if (isMarked(commit)) {
      closeRun(rows, commits)
      revealedRow = null
      rows.push({ hidden: 0, index, lanes: 0 })
      continue
    }
    // Only a commit that would otherwise be folded counts as revealed, so a reveal left on a commit that
    // has since been marked is not one.
    if (revealedRow === null && isRevealed(commit.hash)) {
      closeRun(rows, commits)
      revealedRow = rows.length
      hasRevealedRuns = true
      rows.push({ hidden: 0, index, lanes: 0, revealed: 0 })
    }
    if (revealedRow !== null) {
      const header = rows[revealedRow]
      rows[revealedRow] = { ...header, revealed: (header.revealed ?? 0) + 1 }
      rows.push({ hidden: 0, index, lanes: 0 })
      continue
    }
    const run = rows[rows.length - 1]
    if (run && run.hidden > 0) {
      run.hidden += 1
      continue
    }
    rows.push({ hidden: 1, index, lanes: 0 })
  }
  closeRun(rows, commits)

  return { hasRevealedRuns, revealedRow, rows }
}

export function isRunHeader(row: GraphRow | undefined) {
  return row?.revealed !== undefined
}

export const ROW_HEIGHT = 32
export const REFS_ROW_HEIGHT = 55
// Leave room for branch lines to join inside a collapsed run.
export const RUN_SPLIT = ROW_HEIGHT / 4

export function isRunRow(row: GraphRow | undefined) {
  return row !== undefined && (row.hidden > 0 || isRunHeader(row))
}

export type GraphLayout = Float64Array

export function graphLayout(
  commits: Commit[],
  rows: GraphRow[] | null,
  hasRefs: (commit: Commit) => boolean,
) {
  const count = rows ? rows.length : commits.length
  const layout = new Float64Array(count + 1)
  for (let index = 0; index < count; index += 1) {
    const row = rows?.[index]
    const commit = commits[row ? row.index : index]
    layout[index + 1] =
      layout[index] +
      (!isRunRow(row) && commit && hasRefs(commit) ?
        REFS_ROW_HEIGHT
      : ROW_HEIGHT)
  }
  return layout
}

// Lane lines can extend beyond the loaded commits.
export function layoutRowHeight(layout: GraphLayout, row: number) {
  return row >= 0 && row < layout.length - 1 ?
      layout[row + 1] - layout[row]
    : ROW_HEIGHT
}

export function layoutCommitY(
  layout: GraphLayout,
  rows: GraphRow[] | null,
  row: number,
) {
  return (
    layout[row] +
    ((rows?.[row]?.hidden ?? 0) > 0 ?
      RUN_SPLIT
    : layoutRowHeight(layout, row) / 2)
  )
}

export function layoutRowAt(layout: GraphLayout, offset: number) {
  let low = 0
  let high = layout.length - 2
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (layout[middle] <= offset) {
      low = middle
    } else {
      high = middle - 1
    }
  }
  return Math.max(0, low)
}

// Rows are ordered by the commit they start at, so the row holding a commit is the last one starting at or
// before it.
export function rowIndexOfCommit(rows: GraphRow[], commitIndex: number) {
  let low = 0
  let high = rows.length - 1
  let found = 0
  while (low <= high) {
    const middle = (low + high) >> 1
    if (rows[middle].index <= commitIndex) {
      found = middle
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return found
}

export type SearchHit = {
  commitIndex: number
  detail: string
  kind: ChipKind | "commit"
  label: string
}

// Refs answer what the graph is navigated by, so they are ranked ahead of the commits carrying them. The walk
// is newest first, which is the useful order to cut at once both lists are full.
export function searchGraph(
  commits: Commit[],
  query: string,
  {
    remotes,
    stashesByBase,
  }: { remotes?: string[]; stashesByBase?: Map<string, StashEntry[]> } = {},
): SearchHit[] {
  const needle = query.trim().toLowerCase()
  if (!needle) {
    return []
  }
  const refs: SearchHit[] = []
  const subjects: SearchHit[] = []

  for (
    let index = 0;
    index < commits.length &&
    (refs.length < SEARCH_LIMIT || subjects.length < SEARCH_LIMIT);
    index += 1
  ) {
    const commit = commits[index]
    if (refs.length < SEARCH_LIMIT) {
      for (const ref of commit.refs) {
        const hit = parseRef(ref, remotes)
        if (hit && hit.name.toLowerCase().includes(needle)) {
          refs.push({
            commitIndex: index,
            detail: commit.subject,
            kind: hit.kind,
            label: hit.name,
          })
        }
      }
      for (const entry of stashesByBase?.get(commit.hash) ?? []) {
        if (
          entry.name.toLowerCase().includes(needle) ||
          entry.message.toLowerCase().includes(needle)
        ) {
          refs.push({
            commitIndex: index,
            detail: entry.message,
            kind: "stash",
            label: entry.name,
          })
        }
      }
    }
    if (
      subjects.length < SEARCH_LIMIT &&
      (commit.subject.toLowerCase().includes(needle) ||
        commit.author.toLowerCase().includes(needle) ||
        commit.hash.startsWith(needle))
    ) {
      subjects.push({
        commitIndex: index,
        detail: `${commit.hash.slice(0, 8)} · ${commit.author}`,
        kind: "commit",
        label: commit.subject || "(no subject)",
      })
    }
  }

  return [...refs.slice(0, SEARCH_LIMIT), ...subjects.slice(0, SEARCH_LIMIT)]
}
