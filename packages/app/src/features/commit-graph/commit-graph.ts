import type { PullRequestState } from "@workspace/ipc/generated/PullRequestState"
import type { RefKind } from "@workspace/ipc/generated/RefKind"
import type { CommandResult } from "@workspace/ipc/commands"
import type { CommitTuple } from "@workspace/ipc/generated/CommitTuple"
import type { PendingOperation } from "@workspace/ipc/generated/PendingOperation"
import type { BranchSync } from "@workspace/ipc/generated/BranchSync"
import type { BranchPullRequest } from "@workspace/ipc/generated/BranchPullRequest"
import type { StashEntry } from "@workspace/ipc/generated/StashEntry"
import { isDefaultBranch } from "../diff/diff-title"
import { worktreeDisplayName } from "../working-tree/working-tree-state"

export type Commit = {
  hash: string
  parents: string[]
  author: string
  date: string
  refs: string[]
  subject: string
  lane: number
  parentLanes: number[]
  laneCount: number
  incomingLanes: number[]
  activeLanes: boolean[]
  authorGithubId: number | null
}

export type SquashMergeInference =
  CommandResult<"inferred_squash_merge_edges">[number]

export const PENDING_OPERATION_LABELS = {
  bisect: "bisecting",
  cherryPick: "cherry-picking",
  merge: "merging",
  rebase: "rebasing",
}

// A worktree's identity and its state are one thing: which commit it sits on, whether it is mid-operation and
// how much uncommitted work it holds all belong to the same checkout.
export type RowWorktree = {
  branch: string | null
  changedFiles: number
  head: string
  isCurrent: boolean
  name: string
  path: string
  pendingOperation: PendingOperation | null
  untrackedFiles: number
}

export type DisplayRef = {
  branch: string | null
  label: string
  checkedOut: boolean
  kind: RefKind
  pullRequests: BranchPullRequest[]
  // For a remote ref, the remote it lives on. For a local branch, the remote it is paired with, if any.
  remote: string | null
  sync: BranchSync | null
  // True when the upstream is the default branch under another name, which is where the branch started and
  // not a copy of it.
  tracksDefault: boolean
  // False when the upstream is another local branch.
  tracksRemote: boolean
  worktrees: RowWorktree[]
}

export const REF_LABELS = {
  branch: "Branch",
  remote: "Remote branch",
  tag: "Tag",
}

export type StashChip = { entry: StashEntry; kind: "stash"; occurrence: number }

// A stash is not a ref, but it occupies the same row and competes for the same width, so the two are ordered
// and collapsed as one list.
export type RowChip =
  | StashChip
  | { kind: RefKind; ref: DisplayRef }
  | { kind: "worktree"; worktree: RowWorktree }

export type DisplayRefOptions = {
  branchSync?: Map<string, BranchSync>
  defaultBranch?: string | null
  pullRequests?: Map<string, BranchPullRequest[]>
  remotes?: string[]
  worktrees?: RowWorktree[]
}

export type CommitSelection = {
  kind: "commits"
  branches: { branch: string; sha: string }[]
  commits: Commit[]
  tip: Commit
  base: Commit | null
}

export type RefSelection = {
  kind: RefKind
  ref: DisplayRef
  sha: string
}

export type Selection = CommitSelection | RefSelection

export const GRAPH_HEADER_HEIGHT = 32
export const GRAPH_WIDTH = 112
export const GRAPH_GUTTER = 18
export const LANE_WIDTH = 14
export const GRAPH_MIN_WIDTH = 46
export const GRAPH_MAX_WIDTH = 480
export const GRAPH_COLORS = [
  "#60a5fa",
  "#34d399",
  "#fbbf24",
  "#f472b6",
  "#a78bfa",
  "#22d3ee",
  "#fb923c",
]
const REF_TAIL_LENGTH = 8
const DEFAULT_REMOTES = ["origin"]
// Local branches and stashes are what the graph is navigated by; remotes usually restate a local branch and
// tags are archival, so those are the first to fold into the overflow count when a row runs out of width.
const CHIP_PRIORITY = { worktree: 2, branch: 3, stash: 4, remote: 5, tag: 6 }
// Border, padding, the kind icon and the gaps around it, none of which depend on the label.
const CHIP_FIXED_WIDTH = 32
const CHIP_CHARACTER_WIDTH = 6.1
const CHIP_HEAD_WIDTH = 34
const CHIP_ICON_WIDTH = 15
// The cloud and the gaps before it and its counts.
const CHIP_REMOTE_STATE_WIDTH = 21
// The divider and its padding, the state glyph and the gap after it, none of which depend on the number.
const CHIP_PULL_REQUEST_WIDTH = 21
// A pull request number and a sync label are both drawn a size below the ref name they follow.
const CHIP_MARKER_CHARACTER_WIDTH = 5.2
const CHIP_MORE_WIDTH = 28
// A name cut shorter than this no longer tells one branch from another.
const CHIP_READABLE_CHARACTERS = REF_TAIL_LENGTH * 2
export const CHIP_GAP = 3

export const GRAPH_CHUNK_ROWS = 32
// A row's lines reach the middle of the second row on either side when a run header sits between them.
const GRAPH_CHUNK_REACH = 2

export function graphChunks(firstRow: number, lastRow: number) {
  const chunks = []
  for (
    let chunk = Math.floor(firstRow / GRAPH_CHUNK_ROWS);
    chunk <= Math.floor(lastRow / GRAPH_CHUNK_ROWS);
    chunk += 1
  ) {
    chunks.push(chunk)
  }
  return chunks
}

export function graphChunk<Item extends { end: number; start: number }>(
  chunk: number,
  items: Item[],
) {
  const first = chunk * GRAPH_CHUNK_ROWS
  const last = Math.min(items.length, first + GRAPH_CHUNK_ROWS) - 1
  // The virtualizer hands out a lazy view whose unread entries are holes to slice.
  const drawn = []
  for (
    let index = Math.max(0, first - GRAPH_CHUNK_REACH);
    index <= Math.min(items.length - 1, last + GRAPH_CHUNK_REACH);
    index += 1
  ) {
    drawn.push(items[index])
  }
  return {
    top: items[first].start,
    height: items[last].end - items[first].start,
    items: drawn,
  }
}

export function clampGraphWidth(width: number, minWidth = GRAPH_MIN_WIDTH) {
  return Math.round(Math.max(minWidth, Math.min(GRAPH_MAX_WIDTH, width)))
}

export function fitGraphWidth(commits: Commit[], laneWidth = LANE_WIDTH) {
  let lanes = 0
  for (const commit of commits) {
    lanes = Math.max(
      lanes,
      commit.laneCount,
      commit.lane + 1,
      commit.activeLanes.length,
    )
    for (const lane of commit.parentLanes) {
      lanes = Math.max(lanes, lane + 1)
    }
    for (const lane of commit.incomingLanes) {
      lanes = Math.max(lanes, lane + 1)
    }
  }
  const laneScale = laneWidth / LANE_WIDTH
  return clampGraphWidth(
    GRAPH_GUTTER * laneScale + lanes * laneWidth,
    GRAPH_MIN_WIDTH * laneScale,
  )
}

export function laneColor(lane: number) {
  return GRAPH_COLORS[lane % GRAPH_COLORS.length]
}

// The first parent continues the line the commit is already on, and every other parent is the tip of a branch
// it merged in, which is drawn on the lane that parent lands on.
export function parentEdgeColor(
  commit: Commit,
  parentIndex: number,
  endLane: number,
) {
  return laneColor(parentIndex === 0 ? commit.lane : endLane)
}

export function isCurrentCheckout(refs: string[]) {
  return refs.some((ref) => ref === "HEAD" || ref.startsWith("HEAD -> "))
}

const REF_NAMESPACES = [
  ["branch", "refs/heads/"],
  ["remote", "refs/remotes/"],
  ["tag", "refs/tags/"],
] as const

export function parseRef(decoration: string, remotes = DEFAULT_REMOTES) {
  const checkedOut = decoration.startsWith("HEAD -> ")
  const ref =
    checkedOut ?
      decoration.slice("HEAD -> ".length)
    : decoration.replace(/^tag: /, "")
  const namespace = REF_NAMESPACES.find(([, prefix]) => ref.startsWith(prefix))
  if (!namespace) {
    return null
  }
  const [kind, prefix] = namespace
  const name = ref.slice(prefix.length)
  if (
    kind === "remote" &&
    (/^[^/]+\/HEAD$/.test(name) ||
      remotes.some((remote) => name === `${remote}/HEAD`))
  ) {
    return null
  }
  return { checkedOut, kind, name }
}

// Topological order puts children first, so pushed reachability needs only one pass.
export function unpushedHashes(commits: Commit[], remotes = DEFAULT_REMOTES) {
  const pushed = new Set<string>()
  const unpushed = new Set<string>()
  for (const commit of commits) {
    if (
      pushed.has(commit.hash) ||
      commit.refs.some((decoration) => {
        const ref = parseRef(decoration, remotes)
        return ref?.kind === "remote" && remoteOf(ref.name, remotes) !== null
      })
    ) {
      for (const parent of commit.parents) {
        pushed.add(parent)
      }
    } else {
      unpushed.add(commit.hash)
    }
  }
  return unpushed
}

// A merge edge can land on a lane that is already carrying a line, in which case it joins that line rather than
// opening it, and only the commit that opens a lane draws the segment leaving it.
export function startsLane(commits: Commit[], index: number, lane: number) {
  const commit = commits[index]
  return (
    commit.parentLanes.includes(lane) &&
    (lane === commit.lane ||
      commit.incomingLanes?.includes(lane) ||
      !commits[index - 1]?.activeLanes[lane])
  )
}

// A lane keeps drawing the edge of the commit that last claimed it, so the rows it merely passes through
// belong to that commit and have to read the same as the rest of its line.
export function unpushedLanes(commits: Commit[], unpushed: Set<string>) {
  const owners: boolean[] = []
  return commits.map((commit, index) => {
    const local = unpushed.has(commit.hash)
    for (const lane of commit.parentLanes) {
      if (startsLane(commits, index, lane)) {
        owners[lane] = local
      }
    }
    let mask = 0
    // Beyond the width a graph can show there is nothing left to shade, so the mask stops at the bits a number holds.
    for (
      let lane = 0;
      lane < commit.activeLanes.length && lane < 31;
      lane += 1
    ) {
      if (commit.activeLanes[lane] && owners[lane]) {
        mask |= 1 << lane
      }
    }
    return mask
  })
}

// Twice the size the avatar is drawn at, so it stays sharp on high-density screens.
export function githubAvatarUrl(accountId: number) {
  return `https://avatars.githubusercontent.com/u/${accountId}?s=48`
}

export function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => [...word][0])
    .join("")
    .toUpperCase()
}

export function commitFromTuple([
  hash,
  parents,
  author,
  date,
  refs,
  subject,
  lane,
  parentLanes,
  laneCount,
  incomingLanes,
  activeLanes,
  authorGithubId,
]: CommitTuple): Commit {
  return {
    hash,
    parents,
    author,
    date,
    refs,
    subject,
    lane,
    parentLanes,
    laneCount,
    incomingLanes,
    activeLanes,
    authorGithubId,
  }
}

// The graph is topologically ordered, so a parent always sits at a higher index than its children.
export function ancestryPath(
  commits: Commit[],
  indexA: number,
  indexB: number,
) {
  const first = Math.min(indexA, indexB)
  const last = Math.max(indexA, indexB)
  const indexes = new Map<string, number>()
  for (let index = first; index <= last; index++) {
    indexes.set(commits[index].hash, index)
  }

  const reachesTip = new Array<boolean>(last - first + 1).fill(false)
  reachesTip[0] = true
  for (let index = first; index <= last; index++) {
    if (!reachesTip[index - first]) {
      continue
    }
    for (const parent of commits[index].parents) {
      const parentIndex = indexes.get(parent)
      if (parentIndex !== undefined) {
        reachesTip[parentIndex - first] = true
      }
    }
  }

  const reachesBase = new Array<boolean>(last - first + 1).fill(false)
  reachesBase[last - first] = true
  for (let index = last - 1; index >= first; index--) {
    reachesBase[index - first] = commits[index].parents.some((parent) => {
      const parentIndex = indexes.get(parent)
      return parentIndex !== undefined && reachesBase[parentIndex - first]
    })
  }

  const path: Commit[] = []
  for (let index = first; index <= last; index++) {
    if (reachesTip[index - first] && reachesBase[index - first]) {
      path.push(commits[index])
    }
  }
  return path
}

export function commitSelection(
  commits: Commit[],
  indexA: number,
  indexB: number,
): CommitSelection | null {
  const path = ancestryPath(commits, indexA, indexB)
  if (path.length === 0) {
    return null
  }
  const [baseHash] = path[path.length - 1].parents
  return {
    kind: "commits",
    branches: branchesContaining(commits, Math.min(indexA, indexB)),
    commits: path,
    tip: path[0],
    base:
      baseHash ?
        (commits.find((commit) => commit.hash === baseHash) ?? null)
      : null,
  }
}

export function persistedSelectionRange(
  commits: Commit[],
  hashes: string[],
  isLoading: boolean,
) {
  if (hashes.length === 0) {
    return null
  }
  const selected = hashes
    .map((hash) => commits.find((commit) => commit.hash === hash))
    .filter((commit): commit is Commit => Boolean(commit))
  if (selected.length === hashes.length) {
    return { anchorHash: selected[0].hash, focusHash: selected.at(-1)!.hash }
  }
  return isLoading ? undefined : null
}

export function persistedSelectionHashes(
  range: { anchorHash: string; focusHash: string } | null,
) {
  if (!range) {
    return []
  }
  return range.anchorHash === range.focusHash ?
      [range.anchorHash]
    : [range.anchorHash, range.focusHash]
}

export function persistedSelectionRestore(
  commits: Commit[],
  hashes: string[],
  isLoading: boolean,
) {
  const range = persistedSelectionRange(commits, hashes, isLoading)
  return range === undefined ? undefined : (
      { range, selectedCommitHashes: persistedSelectionHashes(range) }
    )
}

export function persistedGraphPanelParams(
  name: string,
  path: string,
  selectedCommitHashes: string[],
  {
    collapseUnmarked,
    columnWidths,
    detailsExpanded,
  }: {
    collapseUnmarked: boolean
    columnWidths: Record<string, number>
    detailsExpanded: boolean
  },
) {
  return {
    name,
    path,
    selectedCommitHashes,
    userPreferences: {
      collapseUnmarked,
      detailsExpanded,
      ...(Object.keys(columnWidths).length > 0 ? { columnWidths } : {}),
    },
  }
}

export function refSelection(ref: DisplayRef, sha: string): RefSelection {
  return { kind: ref.kind, ref, sha }
}

// Rewriting a range needs a branch that holds it, and a branch holds it when its tip still reaches the newest
// selected commit. The nearest such tip comes first because it carries the fewest unselected commits along.
export function branchesContaining(commits: Commit[], tipIndex: number) {
  const branches: { branch: string; sha: string }[] = []
  const reachesTip = new Set([commits[tipIndex].hash])
  for (let index = tipIndex; index >= 0; index -= 1) {
    const commit = commits[index]
    if (
      index !== tipIndex &&
      commit.parents.some((parent) => reachesTip.has(parent))
    ) {
      reachesTip.add(commit.hash)
    }
    if (!reachesTip.has(commit.hash) || commit.refs.length === 0) {
      continue
    }
    for (const decoration of commit.refs) {
      const ref = parseRef(decoration)
      if (ref?.kind === "branch") {
        branches.push({ branch: ref.name, sha: commit.hash })
      }
    }
  }
  return branches
}

export function defaultBranchHistory(
  commits: Commit[],
  defaultBranch: string | null | undefined,
) {
  if (!defaultBranch) {
    return null
  }
  const defaultTip = commits.findIndex((commit) =>
    commit.refs.some((decoration) => {
      const ref = parseRef(decoration)
      return (
        ref !== null &&
        refRevision({ kind: ref.kind, label: ref.name }) === defaultBranch
      )
    }),
  )
  if (defaultTip === -1) {
    return null
  }
  const hashes = new Set([commits[defaultTip].hash])
  for (let index = defaultTip; index < commits.length; index += 1) {
    if (hashes.has(commits[index].hash)) {
      commits[index].parents.forEach((parent) => hashes.add(parent))
    }
  }
  return {
    hashes,
    name: defaultBranch.replace(/^refs\/(heads\/|remotes\/[^/]+\/)/, ""),
  }
}

// Only first parents count because merging a branch does not make it a stack parent.
export function stackParent(
  commits: Commit[],
  indexes: ReadonlyMap<string, number>,
  defaultHistory: ReturnType<typeof defaultBranchHistory>,
  branch: string,
  sha: string,
) {
  if (!defaultHistory) {
    return null
  }
  let hash = commits[indexes.get(sha) ?? -1]?.parents[0]
  while (hash !== undefined && !defaultHistory.hashes.has(hash)) {
    const commit = commits[indexes.get(hash) ?? -1]
    if (!commit) {
      return null
    }
    const parent = commit.refs
      .map((decoration) => parseRef(decoration))
      .find(
        (ref) =>
          ref?.kind === "branch" &&
          ref.name !== branch &&
          ref.name !== defaultHistory.name,
      )
    if (parent) {
      return parent.name
    }
    hash = commit.parents[0]
  }
  return null
}

const relativeTimeFormatters = new Map<
  Intl.RelativeTimeFormatStyle,
  Intl.RelativeTimeFormat
>()

export function relativeDate(
  value: string,
  style: Intl.RelativeTimeFormatStyle = "long",
) {
  const milliseconds = Date.parse(value)
  if (Number.isNaN(milliseconds)) {
    return value
  }

  const seconds = Math.round((milliseconds - Date.now()) / 1000)
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 31_536_000],
    ["month", 2_592_000],
    ["week", 604_800],
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
    ["second", 1],
  ]
  const [unit, size] =
    units.find(([, size]) => Math.abs(seconds) >= size) ?? units.at(-1)!
  let formatter = relativeTimeFormatters.get(style)
  if (!formatter) {
    formatter = new Intl.RelativeTimeFormat(undefined, {
      numeric: "auto",
      style,
    })
    relativeTimeFormatters.set(style, formatter)
  }
  return formatter.format(Math.round(seconds / size), unit)
}

export function refName(ref: DisplayRef) {
  return ref.branch ?? ref.label
}

export function refRevision({
  kind,
  label,
  branch,
}: {
  kind: RefKind
  label: string
  branch?: string | null
}) {
  const [, prefix] = REF_NAMESPACES.find(([candidate]) => candidate === kind)!
  return `${prefix}${branch ?? label}`
}

export function remoteBranchName(ref: DisplayRef) {
  return ref.remote && ref.label.startsWith(`${ref.remote}/`) ?
      ref.label.slice(ref.remote.length + 1)
    : null
}

export function worktreeChanges({ changedFiles, untrackedFiles }: RowWorktree) {
  return changedFiles + untrackedFiles
}

// A worktree's branch gates cleanup and its dirtiness or pending operation gates fast-forward, none of which moves a ref; untracked files never block.
export function worktreeBranchState(worktrees: RowWorktree[]) {
  return worktrees
    .map((worktree) =>
      [
        worktree.path,
        worktree.branch ?? "",
        worktree.changedFiles > 0,
        worktree.pendingOperation ?? "",
      ].join("\0"),
    )
    .join("\n")
}

// A worktree is drawn inside the chip naming the branch it holds. One that holds no branch, which is what a
// rebase or a bisect leaves behind, has no such chip and becomes one of its own.
export function detachedWorktrees(
  refs: DisplayRef[],
  worktrees: RowWorktree[],
) {
  const attached = new Set(
    refs.flatMap((ref) => ref.worktrees.map((worktree) => worktree.path)),
  )
  return worktrees.filter((worktree) => !attached.has(worktree.path))
}

export function stashChips(stashes: StashEntry[]) {
  const stashCounts = new Map<string, number>()
  return stashes.map((entry) => {
    const occurrence = stashCounts.get(entry.sha) ?? 0
    stashCounts.set(entry.sha, occurrence + 1)
    return { kind: "stash" as const, entry, occurrence }
  })
}

// Every chip on a row competes for the same width, so they are ordered and measured as one list.
export function rowChips(
  refs: DisplayRef[],
  stashes: StashEntry[] = [],
  worktrees: RowWorktree[] = [],
): RowChip[] {
  const chips: RowChip[] = [
    ...refs.map((ref): RowChip => ({ kind: ref.kind, ref })),
    ...stashChips(stashes),
    ...worktrees.map((worktree): RowChip => ({ kind: "worktree", worktree })),
  ]
  return chips.sort((a, b) => chipPriority(a) - chipPriority(b))
}

function chipPriority(chip: RowChip) {
  if (chip.kind === "stash") {
    return CHIP_PRIORITY.stash
  }
  if (chip.kind === "worktree") {
    return chip.worktree.isCurrent ? 0 : CHIP_PRIORITY.worktree
  }
  return refPriority(chip.ref)
}

// A local branch, a checkout and a stash are what the graph is navigated by, so the last of them on a row is
// cut short rather than folded away while enough of its name is left to read.
function isProtectedChip(chip: RowChip) {
  return (
    chip.kind === "stash" ||
    chip.kind === "worktree" ||
    chip.kind === "branch" ||
    chip.ref.checkedOut
  )
}

// Measuring every row would force layout on each scroll frame, so width is estimated from the label instead.
// A chip never renders wider than the whole ref budget, so counting it above that would collapse chips that
// the row still has room for.
export function textChipWidth(label: string, maxWidth: number) {
  return Math.min(
    maxWidth,
    CHIP_FIXED_WIDTH + label.length * CHIP_CHARACTER_WIDTH,
  )
}

// A worktree marker is the icon plus, when it holds uncommitted work, a count.
function worktreeMarkerWidth(worktrees: RowWorktree[]) {
  return worktrees.reduce((total, worktree) => {
    const changes = worktreeChanges(worktree)
    return (
      total +
      CHIP_ICON_WIDTH +
      (changes > 0 ? String(changes).length * CHIP_CHARACTER_WIDTH : 0)
    )
  }, 0)
}

export function chipWidth(chip: RowChip, maxWidth: number) {
  if (chip.kind === "stash") {
    return textChipWidth(chipLabel(chip), maxWidth)
  }
  if (chip.kind === "worktree") {
    return Math.min(
      maxWidth,
      CHIP_FIXED_WIDTH -
        CHIP_ICON_WIDTH +
        worktreeMarkerWidth([chip.worktree]) +
        chipLabel(chip).length * CHIP_CHARACTER_WIDTH,
    )
  }
  const marker = chip.ref.checkedOut ? CHIP_HEAD_WIDTH : 0
  const pullRequest = pullRequestLabel(chip.ref)
  const badge =
    pullRequest ?
      CHIP_PULL_REQUEST_WIDTH * chip.ref.pullRequests.length +
      pullRequest.length * CHIP_MARKER_CHARACTER_WIDTH
    : 0
  const sync =
    (remoteState(chip.ref) ? CHIP_REMOTE_STATE_WIDTH : 0) +
    (syncCounts(chip.ref)?.length ?? 0) * CHIP_MARKER_CHARACTER_WIDTH
  return Math.min(
    maxWidth,
    CHIP_FIXED_WIDTH +
      marker +
      badge +
      sync +
      worktreeMarkerWidth(chip.ref.worktrees) +
      chip.ref.label.length * CHIP_CHARACTER_WIDTH,
  )
}

function chipsWidth(chips: RowChip[], maxWidth: number) {
  return chips.reduce(
    (total, chip, index) =>
      total + chipWidth(chip, maxWidth) + (index > 0 ? CHIP_GAP : 0),
    0,
  )
}

function readableChipWidth(chip: RowChip) {
  return (
    chipWidth(chip, Infinity) -
    Math.max(0, chipLabel(chip).length - CHIP_READABLE_CHARACTERS) *
      CHIP_CHARACTER_WIDTH
  )
}

// How many of the chips fit in the budget, with the lowest priority ones collapsing into a count. Only the
// last chip shown gives up width, so the ones before it are counted whole.
export function visibleChipCount(chips: RowChip[], budget: number) {
  if (chipsWidth(chips, budget) <= budget) {
    return chips.length
  }
  const remaining = budget - CHIP_MORE_WIDTH - CHIP_GAP
  let used = 0
  let count = 0
  for (const [index, chip] of chips.entries()) {
    const start = used + (count > 0 ? CHIP_GAP : 0)
    used = start + chipWidth(chip, budget)
    if (used > remaining) {
      // The last chip leaves nothing behind to count, so it can use the room the count would have taken.
      const room = index === chips.length - 1 ? budget : remaining
      if (isProtectedChip(chip) && start + readableChipWidth(chip) <= room) {
        count += 1
      }
      break
    }
    count += 1
  }
  // A row always shows something, even when its first chip alone is wider than the column allows.
  return Math.max(1, count)
}

export function sameRef(left: DisplayRef, right: DisplayRef) {
  return (
    left.kind === right.kind &&
    refName(left) === refName(right) &&
    (left.kind !== "remote" || left.remote === right.remote)
  )
}

export function chipsContainSelectedRef(
  chips: RowChip[],
  sha: string,
  selectedRef: { ref: DisplayRef; sha: string } | null,
) {
  return (
    selectedRef !== null &&
    selectedRef.sha === sha &&
    chips.some(
      (chip) =>
        chip.kind !== "stash" &&
        chip.kind !== "worktree" &&
        sameRef(chip.ref, selectedRef.ref),
    )
  )
}

export function chipKey(chip: RowChip) {
  if (chip.kind === "stash") {
    return `stash:${chip.entry.sha}:${chip.occurrence}`
  }
  return chip.kind === "worktree" ?
      `worktree:${chip.worktree.path}`
    : refRevision(chip.ref)
}

export function chipLabel(chip: RowChip) {
  if (chip.kind === "stash") {
    return chip.entry.message || chip.entry.name
  }
  return chip.kind === "worktree" ?
      worktreeDisplayName(chip.worktree)
    : chip.ref.label
}

export function worktreeDescription(worktree: RowWorktree) {
  const changes = [
    worktree.changedFiles && `${worktree.changedFiles} changed`,
    worktree.untrackedFiles && `${worktree.untrackedFiles} untracked`,
  ]
    .filter(Boolean)
    .join(", ")
  return [
    worktree.isCurrent ?
      `${worktree.name} is the worktree shown here`
    : `Checked out at ${worktree.name}`,
    worktree.branch ? null : "Not on a branch",
    worktree.pendingOperation &&
      `Currently ${PENDING_OPERATION_LABELS[worktree.pendingOperation]}`,
    changes || null,
  ]
    .filter(Boolean)
    .join("\n")
}

export function worktreeTooltipFacts(worktree: RowWorktree) {
  const [, ...details] = worktreeDescription(worktree).split("\n")
  return [worktree.isCurrent ? "Shown here" : null, ...details].filter(Boolean)
}

export function splitRefLabel(label: string) {
  return label.length <= REF_TAIL_LENGTH ?
      { start: label, end: "" }
    : {
        start: label.slice(0, -REF_TAIL_LENGTH),
        end: label.slice(-REF_TAIL_LENGTH),
      }
}

function refPriority(ref: DisplayRef) {
  if (ref.checkedOut) {
    return 0
  }
  if (ref.worktrees.length > 0) {
    return 1
  }
  return CHIP_PRIORITY[ref.kind]
}

export const PULL_REQUEST_STATE_LABELS: Record<PullRequestState, string> = {
  open: "Open",
  draft: "Draft",
  merged: "Merged",
  closed: "Closed",
}

export function indexPullRequests(entries: BranchPullRequest[]) {
  const indexed = new Map<string, BranchPullRequest[]>()
  for (const entry of entries) {
    const ref = `${entry.remote}/${entry.branch}`
    const requests = indexed.get(ref) ?? []
    requests.push(entry)
    indexed.set(ref, requests)
  }
  return indexed
}

export function pullRequestLabel({ pullRequests }: DisplayRef) {
  return pullRequests.map((request) => `#${request.number}`).join(" ") || null
}

export function pullRequestStatus(
  pullRequest: BranchPullRequest,
  { pullRequests }: DisplayRef,
) {
  return `${pullRequests.length > 1 ? pullRequest.repository : ""}#${pullRequest.number} ${PULL_REQUEST_STATE_LABELS[pullRequest.state]}`
}

export function pullRequestDescription(pullRequest: BranchPullRequest) {
  return `${pullRequest.host}/${pullRequest.repository}#${pullRequest.number} ${PULL_REQUEST_STATE_LABELS[pullRequest.state]} · ${pullRequest.title}`
}

export function remoteState(ref: DisplayRef) {
  const { kind, remote, sync, tracksDefault, tracksRemote } = ref
  if (sync?.isGone) {
    return tracksRemote ? "gone" : null
  }
  if (kind === "remote") {
    return remote ? "pushed" : null
  }
  if (!tracksDefault && (remote || tracksRemote)) {
    return syncCounts(ref) ? "pushed" : "synced"
  }
  return null
}

export function syncCounts({ sync }: DisplayRef) {
  if (!sync || sync.isGone) {
    return null
  }
  const counts = [
    sync.ahead && `↑${sync.ahead}`,
    sync.behind && `↓${sync.behind}`,
  ].filter(Boolean)
  return counts.length > 0 ? counts.join(" ") : null
}

export function syncDescription({
  pullRequests,
  remote,
  sync,
  tracksRemote,
}: DisplayRef) {
  if (!sync) {
    return null
  }
  if (sync.isGone) {
    return tracksRemote ?
        "Upstream gone from the remote"
      : `Upstream ${sync.upstream} is gone`
  }
  if (!sync.upstream) {
    if (remote) {
      return `Same commit as ${remote}/${sync.branch}, no upstream set`
    }
    // A pull request can only come from a pushed branch, whatever its upstream says.
    return pullRequests.length === 0 ?
        "Not pushed to a remote"
      : "No upstream set"
  }
  const counts = [
    sync.ahead && `${sync.ahead} ahead`,
    sync.behind && `${sync.behind} behind`,
  ].filter(Boolean)
  return counts.length > 0 ?
      `${sync.upstream}: ${counts.join(", ")}`
    : `In sync with ${sync.upstream}`
}

export function chipDescription(chip: RowChip) {
  if (chip.kind === "stash") {
    return null
  }
  if (chip.kind === "worktree") {
    return worktreeChipStatus(chip.worktree) ?? "Checked-out worktree"
  }
  const { ref } = chip
  const facts = [
    ref.checkedOut && "Currently checked out",
    ...ref.worktrees.flatMap((worktree) =>
      worktreeDescription(worktree).split("\n"),
    ),
    ...ref.pullRequests.map(
      (pullRequest) => `Pull request ${pullRequestStatus(pullRequest, ref)}`,
    ),
    // An entry that draws no sync state does not describe it either.
    (remoteState(ref) || syncCounts(ref)) && syncDescription(ref),
  ].filter(Boolean)
  return facts.length > 0 ? facts.join(". ") : null
}

function worktreeChipStatus(worktree: RowWorktree) {
  const facts =
    worktree.name === worktreeDisplayName(worktree) ?
      worktreeTooltipFacts(worktree)
    : worktreeDescription(worktree).split("\n")
  return facts.join(". ") || null
}

export function otherWorktree(ref: DisplayRef) {
  return ref.worktrees.find((worktree) => !worktree.isCurrent)
}

export function chipAriaLabel(chip: RowChip) {
  if (chip.kind === "stash") {
    const { message, name } = chip.entry
    return `Show the changes in ${message ? `${message}, ${name}` : name}`
  }
  if (chip.kind === "worktree") {
    return worktreeChanges(chip.worktree) > 0 ?
        `Show uncommitted changes in ${chipLabel(chip)}`
      : `The ${chipLabel(chip)} worktree`
  }
  const label = chipLabel(chip)
  const elsewhere = otherWorktree(chip.ref)
  if (!elsewhere) {
    return chip.ref.checkedOut ? `${label}, checked out` : label
  }
  const place = `in the ${elsewhere.name} worktree`
  return `${label}, checked out ${chip.ref.checkedOut ? `here and ${place}` : place}`
}

// Says all a chip's tooltip says, so it is heard without focus too, except what the chip's name already says.
export function chipStatus(chip: RowChip) {
  if (chip.kind === "stash") {
    return chip.entry.branch ? `On ${chip.entry.branch}` : null
  }
  if (chip.kind === "worktree") {
    return worktreeChipStatus(chip.worktree)
  }
  const { ref } = chip
  const named = otherWorktree(ref)
  return (
    [
      ...ref.worktrees.flatMap((worktree) => {
        const [place, ...details] = worktreeDescription(worktree).split("\n")
        return [
          worktree !== named && place,
          // Read in a row, one worktree's pending operation and changes would run into the next one's.
          ...(ref.worktrees.length > 1 && details.length > 0 ?
            [`${worktree.name}: ${details.join(", ")}`]
          : details),
        ]
      }),
      ...ref.pullRequests.map(
        (pullRequest) =>
          `Pull request ${pullRequestStatus(pullRequest, ref)}: ${pullRequest.title}`,
      ),
      syncDescription(ref),
    ]
      .filter(Boolean)
      .join(". ") || null
  )
}

function stillDescribes(ref: string) {
  return ({ movedOnRefs }: BranchPullRequest) => !movedOnRefs.includes(ref)
}

function branchPullRequests(
  branch: string,
  upstream: string | null,
  remotes: string[],
  pullRequests: Map<string, BranchPullRequest[]> | undefined,
) {
  if (!upstream) {
    const matches = remotes
      .map((remote) => pullRequests?.get(`${remote}/${branch}`))
      .filter((requests) => requests !== undefined)
    const first = matches[0] ?? []
    return (
        matches.every(
          (requests) =>
            requests.length === first.length &&
            requests.every((request) =>
              first.some((candidate) => candidate.url === request.url),
            ),
        )
      ) ?
        first
      : []
  }
  const remote = remoteOf(upstream, remotes)
  return remote ? (pullRequests?.get(upstream) ?? []) : []
}

// A remote's name may itself contain slashes, so which remote a ref belongs to can only be read from the
// remotes the repository actually has.
function remoteOf(ref: string, remotes: string[]) {
  return remotes.find((remote) => ref.startsWith(`${remote}/`)) ?? null
}

// The upstream a branch tracks is the pairing its ahead and behind counts are measured against, so a chip
// that reports those counts has to pair with that remote and not merely the first one carrying the same name.
// Only a branch that tracks nothing is paired by name.
function trackedRemote(
  branch: string,
  remoteRefs: string[],
  remotes: string[],
  sync: BranchSync | null,
) {
  const upstream = sync?.upstream
  if (upstream) {
    const tracked = remoteOf(upstream, remotes)
    return tracked && remoteRefs.includes(upstream) ?
        { remote: tracked, ref: upstream }
      : null
  }
  const remote = remotes.find((candidate) =>
    remoteRefs.includes(`${candidate}/${branch}`),
  )
  return remote ? { remote, ref: `${remote}/${branch}` } : null
}

export function displayRefs(
  refs: string[],
  {
    branchSync,
    defaultBranch = null,
    pullRequests,
    remotes = DEFAULT_REMOTES,
    worktrees = [],
  }: DisplayRefOptions = {},
) {
  const parsed = refs
    .map((ref) => parseRef(ref, remotes))
    .filter((ref) => ref !== null)
  const remoteRefs = parsed
    .filter((ref) => ref.kind === "remote")
    .map((ref) => ref.name)
  const pairedRemoteRefs = new Set<string>()
  const result: DisplayRef[] = []

  for (const { checkedOut, kind, name: branch } of parsed) {
    if (kind !== "branch") {
      continue
    }
    const sync = branchSync?.get(branch) ?? null
    const tracking = trackedRemote(branch, remoteRefs, remotes, sync)
    const tracksDefault =
      isDefaultBranch(
        `refs/remotes/${sync?.upstream}`,
        defaultBranch,
        remotes,
      ) && !isDefaultBranch(`refs/heads/${branch}`, defaultBranch, remotes)
    if (tracking && !tracksDefault) {
      pairedRemoteRefs.add(tracking.ref)
    }
    result.push({
      branch,
      label: branch,
      checkedOut,
      kind: "branch",
      pullRequests: branchPullRequests(
        branch,
        sync?.upstream ?? tracking?.ref ?? null,
        remotes,
        pullRequests,
      ).filter(stillDescribes(`refs/heads/${branch}`)),
      remote: tracking?.remote ?? null,
      sync,
      tracksDefault,
      tracksRemote: Boolean(sync?.upstream && remoteOf(sync.upstream, remotes)),
      worktrees: worktrees.filter((worktree) => worktree.branch === branch),
    })
  }

  for (const { checkedOut, kind, name } of parsed) {
    const isRemote = kind === "remote"
    if (kind === "branch" || (isRemote && pairedRemoteRefs.has(name))) {
      continue
    }
    result.push({
      branch: null,
      label: name,
      checkedOut,
      kind,
      pullRequests:
        isRemote ?
          (pullRequests?.get(name) ?? []).filter(
            stillDescribes(`refs/remotes/${name}`),
          )
        : [],
      // Null for a ref whose remote is no longer configured, which leaves nothing to push to.
      remote: isRemote ? remoteOf(name, remotes) : null,
      sync: null,
      tracksDefault: false,
      tracksRemote: false,
      worktrees: [],
    })
  }

  return result.sort((a, b) => refPriority(a) - refPriority(b))
}
