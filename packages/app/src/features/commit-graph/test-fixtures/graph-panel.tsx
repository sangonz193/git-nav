import type { CommandArgs } from "@workspace/ipc/commands"
import type { CommitTuple } from "@workspace/ipc/generated/CommitTuple"
import type { ConflictPrediction } from "@workspace/ipc/generated/ConflictPrediction"
import type { FastForwardCandidate } from "@workspace/ipc/generated/FastForwardCandidate"
import { jest, spyOn } from "bun:test"
import assert from "node:assert/strict"
import { onlineManager, QueryClientProvider } from "@tanstack/react-query"
import { emit } from "@tauri-apps/api/event"
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks"
import type { DockviewPanelApi, IDockviewPanelProps } from "dockview-react"
import { type HTMLElement as TestElement, Window } from "happy-dom"
import { act, useEffect, useState, type ReactNode } from "react"

import type { GraphPanelParams } from "../../../lib/panel-params"
import type { PickerCandidate } from "../ref-picker-search"

const mode = process.argv[2]
const linked = mode === "linked"
const rename = mode.startsWith("rename-")
const shortRunRefresh = mode === "short-run-refresh"
const clickDuringRefresh = mode.startsWith("click-during-refresh")
const clickDuringCollapsedRefresh = mode === "click-during-refresh-collapsed"
const dragDuringRefresh = mode.startsWith("drag-during-refresh")
const dragDuringShrinkingRefresh = mode === "drag-during-refresh-shrinking"
const chipVisibilityAnchor = mode === "chip-visibility-anchor"
const lateUpstream = mode === "late-upstream"
const lateRemotes = mode === "late-remotes"
const defaultBranchChip = mode === "default-branch-chip"
const testingStash = mode === "stash"
const testingCompactToolbar = mode === "compact-toolbar"
const movingSelection = mode === "moving-selection"
const phoneMenus = mode === "phone-menus"
const testingPredictionQueue = mode === "picker-prediction-queue"
const testingMenus =
  mode === "menus" || movingSelection || testingPredictionQueue || phoneMenus
const filtered = mode === "filtered" || linked || rename
const testingTouch = mode.startsWith("touch-")
const touchWithBranch = mode === "touch-hold-narrow-branch"
const touchOutsideRange = mode === "touch-hold-narrow-range"
const testingRefresh =
  mode === "refresh" ||
  shortRunRefresh ||
  clickDuringRefresh ||
  dragDuringRefresh ||
  chipVisibilityAnchor ||
  lateUpstream ||
  lateRemotes ||
  defaultBranchChip ||
  mode === "resize" ||
  filtered ||
  testingMenus ||
  testingCompactToolbar ||
  testingTouch
const browser = mode === "browser"
const undoingOffline = mode === "undo-offline"
const undoingLate = mode === "undo-late" || undoingOffline
const undoing = mode === "undo" || undoingLate
const choosingDefault = mode === "repository-default"
const testingCleanup = mode === "branch-cleanup-selection"
const testingPreview = mode === "fast-forward-preview"
const choosingWorktree = mode === "worktree" || undoing
const window = new Window({ url: "http://localhost" })
Object.assign(globalThis, {
  window,
  document: window.document,
  localStorage: window.localStorage,
  ResizeObserver: window.ResizeObserver,
  DOMRect: window.DOMRect,
  HTMLElement: window.HTMLElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLTextAreaElement: window.HTMLTextAreaElement,
  HTMLFormElement: window.HTMLFormElement,
  NodeFilter: window.NodeFilter,
  MutationObserver: window.MutationObserver,
  CustomEvent: window.CustomEvent,
  KeyboardEvent: window.KeyboardEvent,
  CSS: window.CSS,
  Element: window.Element,
  Node: window.Node,
  getComputedStyle: window.getComputedStyle.bind(window),
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  IS_REACT_ACT_ENVIRONMENT: true,
})
Object.defineProperties(window.HTMLElement.prototype, {
  clientHeight: { get: () => 360 },
  offsetHeight: { get: () => 360 },
  offsetWidth: { get: () => 950 },
})
window.HTMLCanvasElement.prototype.getContext = () => null

onlineManager.setOnline(mode !== "offline" && !undoingOffline)

const repoPath = "/code/app"
const worktree = { branch: "feature", head: "abc123", path: "/code/feature" }
let featureDetached = false
let featureRemoved = false
const mainWorktree = { branch: "main", head: "def456", path: repoPath }
const graphPath = "/app"
// The wide branch fills the ref budget on its own, which folds the dirty worktree's branch into the overflow.
const wideWorktree = {
  branch:
    "feature/a-branch-name-long-enough-to-fill-the-whole-commit-column-alone-with-room-to-spare",
  head: "commit-5",
  name: "wide",
  path: graphPath,
}
// git worktree add --force checks out a branch that is already checked out elsewhere.
const copyWorktree = { ...wideWorktree, name: "copy", path: "/code/copy" }
// Their branches have no ref on the commits they sit on, so each gets a worktree chip.
const strayWorktrees = [
  { branch: "stray", head: "commit-7", name: "out", path: "/code/out" },
  { branch: "loose", head: "commit-8", name: "loose", path: "/code/loose" },
]
const foldedWorktree = {
  branch: "folded",
  head: "commit-5",
  name: "folded",
  path: "/code/folded",
}
const cleanOptions = {
  deleteMergedPullRequestBranches: false,
  deleteMergedBranches: true,
  deleteSquashMergedBranches: false,
  includeRemoteBranches: false,
}
const cleanupCandidate = {
  branch: "order-filters",
  missingWorktrees: [],
  reference: "refs/heads/order-filters",
  reasons: ["mergedIntoDefaultBranch"],
}
const noop = () => undefined
let status = Promise.withResolvers<unknown[]>()
const idle = {
  isRunning: false,
  completedAt: null,
  succeededAt: null,
  error: null,
}
const actions: string[] = []
const settingWrites: { key: string; value: unknown }[] = []
const predictionRequests: { command: string; args: unknown }[] = []
const pendingPredictions = new Map<string, () => void>()
const tracked = {
  branch: "feature",
  upstream: "origin/feature",
  isGone: false,
  ahead: 0,
  behind: 0,
}
const gone = (branch: string) => ({ ...tracked, branch, isGone: true })
const lateBranchStatus = Promise.withResolvers<unknown[]>()
const lateRepository = Promise.withResolvers<unknown>()
let branchStatus: Promise<unknown[]> | unknown[] =
  lateUpstream ?
    lateBranchStatus.promise
  : [
      tracked,
      gone("old"),
      ...(defaultBranchChip ?
        [{ ...tracked, branch: "x", upstream: "origin/main" }]
      : []),
      ...(testingMenus ?
        [
          {
            ...tracked,
            branch: wideWorktree.branch,
            upstream: `origin/${wideWorktree.branch}`,
            ahead: 2,
          },
        ]
      : []),
    ]
const pullRequest = {
  branch: "feature",
  remote: "origin",
  number: 1,
  state: "open",
  host: "github.com",
  repository: "org/app",
  movedOnRefs: [],
  title: "Feature",
  url: "https://github.com/org/app/pull/1",
}
let pullRequests: Promise<unknown[]> | unknown[] =
  linked ? [{ ...pullRequest, branch: "other" }]
  : testingMenus ? [{ ...pullRequest, branch: wideWorktree.branch }]
  : []
let changedFiles = 0
const branchTips = new Map(
  ["release", "shipped", "tangled", "moving"].map((name) => [
    name,
    `${name}-tip`,
  ]),
)
let cleanupReads = 0
let fastForwardReads = 0
const staging = "refs/remotes/origin/staging"
let defaultBranchOverride: string | null = defaultBranchChip ? staging : null
let currentBranch = "main"
let headSha = "commit-0"
let confirmedCleanup: unknown
let confirmedFastForward: unknown
let pendingPreview = Promise.withResolvers<{
  target: string
  candidates: FastForwardCandidate[]
}>()
const stash = {
  base: null,
  branch: null,
  date: "2026-01-01",
  message: "Saved changes",
  name: "stash@{0}",
  sha: "saved",
}
let stashes =
  testingStash ?
    [
      stash,
      { ...stash, name: "stash@{1}" },
      {
        ...stash,
        branch: "feature",
        message: "",
        name: "stash@{2}",
        sha: "unnamed",
      },
    ]
  : testingCompactToolbar ? [stash]
  : testingMenus ? [{ ...stash, base: "commit-3", branch: "feature" }]
  : []

const streams: { id: number; reject: (error: string) => void }[] = []
const graphReads: string[] = []
const statusReads: string[] = []
const statusPaths: (string[] | undefined)[] = []
const fingerprintReads: string[] = []
let fingerprint: string | Promise<string> = "unchanged"
let pullRequestsVersion: string | null = null
const undos: { finish: () => void; repoPath: string; updates: unknown }[] = []
const done = { done: { hasMore: false } }
const fastForwardUpdates = (operation: number) => [
  {
    after: "def456",
    before: `abc12${operation}`,
    reference: "refs/heads/feature",
  },
]
const mockCommands = {
  invoke(command: string, args?: unknown) {
    if (command.startsWith("predict_"))
      predictionRequests.push({ command, args })
    switch (command) {
      case "project_snapshot":
        return {
          worktrees:
            testingMenus ?
              [
                ...(featureRemoved ?
                  []
                : [
                    {
                      ...worktree,
                      head: "commit-10",
                      isDetached: featureDetached,
                      name: "feature",
                    },
                  ]),
                wideWorktree,
                foldedWorktree,
                copyWorktree,
                ...strayWorktrees,
              ]
            : choosingWorktree ? [mainWorktree, worktree]
            : testingRefresh || testingStash || browser ? []
            : [worktree],
        }
      case "worktree_status":
        statusReads.push((args as { repoPath: string }).repoPath)
        statusPaths.push((args as { worktreePaths?: string[] }).worktreePaths)
        if (undoing || choosingDefault || testingCleanup) return []
        if (testingMenus)
          return [
            {
              ...foldedWorktree,
              isDetached: false,
              changedFiles: 2,
              untrackedFiles: 1,
              pendingOperation: null,
            },
            {
              ...copyWorktree,
              isDetached: false,
              changedFiles: 1,
              untrackedFiles: 0,
              pendingOperation: "rebase",
            },
          ]
        return testingRefresh || testingStash || browser ? [] : status.promise
      case "preview_cleanup_candidates":
        cleanupReads++
        if (testingCleanup) {
          const { options } = args as { options: typeof cleanOptions }
          const local = {
            ...cleanupCandidate,
            reasons: ["squashMergedPullRequest"],
          }
          return options.includeRemoteBranches ?
              [
                local,
                {
                  ...local,
                  branch: "origin/order-filters",
                  reference: "refs/remotes/origin/order-filters",
                },
              ]
            : [local]
        }
        return defaultBranchOverride ? [cleanupCandidate] : []
      case "preview_fast_forward_candidates":
        fastForwardReads++
        if (testingPreview) return pendingPreview.promise
        return {
          target: defaultBranchOverride ?? "refs/heads/main",
          candidates: [{ ...worktree, blocker: changedFiles ? "dirty" : null }],
        }
      case "undo_ref_updates": {
        actions.push(command)
        const undo = Promise.withResolvers<null>()
        const { repoPath, updates } = args as {
          repoPath: string
          updates: unknown
        }
        undos.push({ repoPath, updates, finish: () => undo.resolve(null) })
        return undo.promise
      }
      case "delete_squashed_branches":
        actions.push(command)
        confirmedCleanup = args
        return { candidates: [], deleted: [], failed: [] }
      case "fast_forward_merged_branches": {
        actions.push(command)
        confirmedFastForward = args
        const operation = actions.filter((action) => action === command).length
        return undoing ?
            {
              target: "main",
              moved: operation === 1 ? ["feature"] : ["feature", "old"],
              failed: [],
              updates: fastForwardUpdates(operation),
            }
          : { target: "main", moved: [], failed: [], updates: [] }
      }
      case "branch_sync":
        return branchStatus
      case "branch_pull_requests":
        return pullRequests
      case "stash_list":
        return stashes
      case "inferred_squash_merge_edges":
        return shortRunRefresh ? [["commit-2", "commit-3"]] : []
      case "settings":
        return {}
      case "set_setting":
        settingWrites.push(args as (typeof settingWrites)[number])
        return
      case "repository_fingerprint":
        fingerprintReads.push((args as { repoPath: string }).repoPath)
        return fingerprint
      case "watch_repository":
        return {
          projectId: repoPath,
          autoFetch: false,
          fetch: idle,
          pullRequests: idle,
          pullRequestsVersion,
          isWatchingFiles: browser || mode === "watched-files",
        }
      case "stream_commit_graph": {
        const { onBatch, repoPath } = args as {
          onBatch: { id: number }
          repoPath: string
        }
        graphReads.push(repoPath)
        if (testingRefresh) {
          const invoke = Promise.withResolvers<void>()
          streams.push({ id: onBatch.id, reject: invoke.reject })
          if (
            streams.length !== 2 ||
            shortRunRefresh ||
            clickDuringRefresh ||
            dragDuringRefresh
          )
            invoke.resolve()
          return invoke.promise
        }
        Reflect.get(window, "__TAURI_INTERNALS__").runCallback(onBatch.id, {
          index: 0,
          message: done,
        })
        return null
      }
      case "repository_references":
        if (choosingDefault)
          return [{ kind: "remote", name: "origin/staging", revision: staging }]
        return [...branchTips].map(([name, sha]) => ({
          kind: "branch",
          name,
          revision: `refs/heads/${name}`,
          sha,
        }))
      case "predict_merge_conflicts":
        return {
          commit: "commit-0",
          files: ["a.txt"],
          outcome: "conflicts",
          subject: "Subject 0",
        }
      case "predict_revert_conflicts": {
        const step = { commit: "commit-1", subject: "Subject 1" }
        const { onto, tip } = args as { onto: string; tip: string }
        if (testingPredictionQueue) {
          const pending = Promise.withResolvers<ConflictPrediction>()
          pendingPredictions.set(onto, () =>
            pending.resolve(
              onto === "shipped-tip" ?
                { ...step, outcome: "empty" }
              : { outcome: "clean" },
            ),
          )
          return pending.promise
        }
        if (movingSelection && tip === "commit-9") return { outcome: "clean" }
        switch (onto) {
          case "moving-tip":
            return { outcome: "clean" }
          case "shipped-tip":
            return { ...step, outcome: "empty" }
          case "tangled-tip":
          case "moving-moved":
            return { ...step, files: ["a.txt"], outcome: "conflicts" }
          default:
            return new Promise(noop)
        }
      }
      case "branch_operation_state":
        if (!testingMenus) throw new Error("Branch lookup failed")
        return {
          exists: true,
          sha: "release-tip",
          isCurrentWorktree: false,
          isDirty: false,
          pendingOperation: null,
          worktreePath: null,
        }
      case "repository_state":
        if (lateRemotes) return lateRepository.promise
        return (
            testingMenus ||
              browser ||
              mode === "refresh" ||
              choosingDefault ||
              defaultBranchChip ||
              touchWithBranch ||
              touchOutsideRange
          ) ?
            {
              currentBranch,
              defaultBranch: defaultBranchOverride ?? "refs/heads/main",
              defaultBranchOverride,
              headSha,
              isDetached: false,
              isDirty: false,
              pendingOperation: null,
              remote: testingMenus ? "origin" : null,
              remotes: testingMenus || defaultBranchChip ? ["origin"] : [],
            }
          : null
      case "set_repository_default_branch":
        defaultBranchOverride = (args as { reference: string | null }).reference
        return null
      case "unwatch_repository":
        return null
      default:
        throw new Error(`Unexpected command: ${command}`)
    }
  },
}

const browserStreams: GraphEventSource[] = []
class GraphEventSource extends EventTarget {
  readonly offset: number
  closed = false

  constructor(url: string) {
    super()
    this.offset = Number(
      new URL(url, window.location.href).searchParams.get("offset"),
    )
    browserStreams.push(this)
  }

  close() {
    this.closed = true
  }

  send(type: string, data: unknown) {
    assert.ok(!this.closed)
    this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }))
  }
}

if (browser) {
  Object.assign(globalThis, {
    EventSource: GraphEventSource,
    fetch: async (url: string, init: RequestInit) =>
      Response.json(
        await mockCommands.invoke(
          url.slice("/api/".length),
          JSON.parse(String(init.body)),
        ),
      ),
  })
} else {
  mockIPC(mockCommands.invoke, { shouldMockEvents: true })
}

const { createRoot } = await import("react-dom/client")
const { createQueryClient } = await import("../../../lib/query-client")
const { useGraphData } = await import("../use-graph-data")
const { useRepositoryCheck } = await import("../use-repository-check")
const { useBranchCleanup } = await import("../use-branch-cleanup")
const { useBranchFastForward } = await import("../use-branch-fast-forward")
const { REFS_ROW_HEIGHT } = await import("../commit-graph-view")

const { RepositorySyncContext, WatchedProjectContext, useRepositoryWatch } =
  await import("../use-repository-sync")

function GraphWindow({
  children,
  path = repoPath,
}: {
  children: ReactNode
  path?: string
}) {
  const { sync, watchedProject } = useRepositoryWatch(path, path, true, noop)
  return (
    <QueryClientProvider client={client}>
      <WatchedProjectContext value={watchedProject}>
        <RepositorySyncContext value={sync}>{children}</RepositorySyncContext>
      </WatchedProjectContext>
    </QueryClientProvider>
  )
}

export function Harness() {
  const graph = useGraphData({ onError: noop, repoPath })
  const options = { ...graph, cleanOptions, repoPath }
  const cleanup = useBranchCleanup(options)
  const fastForward = useBranchFastForward({ ...options, onCompleted: noop })
  return (
    <>
      <button onClick={cleanup.clean} />
      <button onClick={fastForward.fastForward} />
      <button onClick={graph.refreshGraph} />
      <output>
        {cleanup.isPreviewPending || fastForward.isPreviewPending ?
          "loading"
        : String(fastForward.candidateCount)}
      </output>
    </>
  )
}

const client = createQueryClient()
const container = document.createElement("div")
document.body.append(container)
const root = createRoot(container)

async function waitUntil(condition: () => boolean) {
  for (let attempt = 0; attempt < 40 && !condition(); attempt++) {
    await act(async () => Bun.sleep(5))
  }
  assert.ok(condition())
}

async function waitForBadge(expected: string) {
  for (
    let attempt = 0;
    attempt < 40 && container.textContent !== expected;
    attempt++
  ) {
    await act(async () => Bun.sleep(5))
  }
  assert.equal(container.textContent, expected)
}

async function testBadges() {
  await act(async () => {
    root.render(
      <GraphWindow>
        <Harness />
      </GraphWindow>,
    )
  })
  await waitForBadge("1")
  assert.deepEqual([cleanupReads, fastForwardReads], [1, 1])

  await act(async () => {
    changedFiles = 1
    status.resolve([
      { ...worktree, changedFiles, untrackedFiles: 0, pendingOperation: null },
    ])
  })
  await waitForBadge("0")
  assert.deepEqual([cleanupReads, fastForwardReads], [2, 2])
  await act(async () => {
    for (const button of container.querySelectorAll("button")) button.click()
  })
  assert.deepEqual(actions, [
    "delete_squashed_branches",
    "fast_forward_merged_branches",
  ])
}

async function testFastForwardPreview() {
  function Preview({ graphVersion }: { graphVersion: number }) {
    const preview = useBranchFastForward({
      cleanOptions,
      graphVersion,
      pullRequestVersion: null,
      onCompleted: noop,
      repoPath,
      worktreeState: null,
    })
    return <output>{preview.previewError ?? preview.candidateCount}</output>
  }
  const render = (version: number) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Preview graphVersion={version} />
          <Preview graphVersion={0} />
        </QueryClientProvider>,
      ),
    )
  const result = {
    target: staging,
    candidates: [{ branch: "staging", worktree: null, blocker: null }],
  }
  await render(1)
  await act(async () => pendingPreview.resolve(result))
  await waitForBadge("11")
  assert.equal(fastForwardReads, 2)

  pendingPreview = Promise.withResolvers()
  await render(2)
  await waitUntil(() => fastForwardReads === 3)
  await act(async () => pendingPreview.reject("Preview failed"))
  await waitForBadge("Preview failed1")
  assert.equal(fastForwardReads, 3)

  pendingPreview = Promise.withResolvers()
  await render(3)
  await waitUntil(() => fastForwardReads === 4)
  await render(4)
  assert.equal(fastForwardReads, 4)
  await act(async () => pendingPreview.resolve(result))
  await waitUntil(() => fastForwardReads === 5)
  await waitForBadge("11")
}

function refs(n: number) {
  if (clickDuringCollapsedRefresh) return [`tag: refs/tags/v${n}`]
  if (chipVisibilityAnchor) return [`refs/heads/b${n}`]
  if (defaultBranchChip && n === 5)
    return ["refs/heads/x", "refs/remotes/origin/main"]
  if (defaultBranchChip) return n === 10 ? ["tag: refs/tags/v1"] : []
  if (lateUpstream || lateRemotes)
    return n === 5 ? ["refs/heads/local", "refs/remotes/origin/local"] : []
  if (shortRunRefresh)
    return streams.length > 1 && (n === 1 || n === 2) ?
        []
      : [`tag: refs/tags/v${n}`]
  if ((touchWithBranch || touchOutsideRange) && n === 0)
    return ["refs/heads/feature"]
  if (testingMenus && n === 5)
    return [
      `HEAD -> refs/heads/${wideWorktree.branch}`,
      `refs/heads/${foldedWorktree.branch}`,
    ]
  if (movingSelection)
    return n === (streams.length === 1 ? 10 : 9) ? ["refs/heads/feature"] : []
  if (testingMenus) return n === 10 ? ["refs/heads/feature"] : []
  if (!filtered || [9, 11].includes(n)) return []
  if (rename && Math.abs(n - 900) === 1) return []
  if (rename && n === 900)
    return [`refs/heads/${streams.length >= 3 ? "new" : "old"}`]
  return [n === 10 ? "refs/heads/feature" : `tag: refs/tags/v${n}`]
}

function batch(start: number, count: number) {
  return {
    batch: Array.from({ length: count }, (_, index): CommitTuple => {
      const n = start + index
      return [
        `commit-${n}`,
        [`commit-${n + 1}`],
        "Ada",
        "2026-01-01",
        refs(n),
        `Subject ${n}`,
        0,
        [0],
        1,
        [0],
        [true],
        null,
      ]
    }),
  }
}

async function testStashMenu() {
  const trigger = [
    ...container.querySelectorAll('[aria-haspopup="menu"]'),
  ].find((element) => element.textContent === `Stash${stashes.length}`)!
  const key = (value: string) =>
    new KeyboardEvent("keydown", { bubbles: true, key: value })
  const stashTrigger = (index: number) =>
    [
      ...document.querySelectorAll(
        '[role="menuitem"][aria-haspopup="menu"]:has(.commit-ref-stash)',
      ),
    ][index]
  const submenu = () => document.querySelectorAll('[role="menu"]')[1]

  await act(async () => trigger.dispatchEvent(key("Enter")))
  const first = stashTrigger(0)!
  const second = stashTrigger(1)!
  assert.ok(first.textContent.includes("stash@{0}"), "first stash is labelled")
  assert.ok(
    second.textContent.includes("stash@{1}"),
    "second stash is labelled",
  )
  assert.ok(
    first.getAttribute("aria-label")?.startsWith("stash@{0}"),
    "first stash's accessible name leads with its name",
  )
  assert.ok(
    second.getAttribute("aria-label")?.startsWith("stash@{1}"),
    "second stash's accessible name leads with its name",
  )
  const unnamed = stashTrigger(2)!
  assert.equal(
    unnamed.textContent,
    "stash@{2}· feature",
    "a stash without a message shows its name once",
  )
  assert.equal(unnamed.getAttribute("aria-label"), "stash@{2} · feature")
  await act(async () => first.dispatchEvent(key("ArrowRight")))
  const open = submenu()
  assert.ok(open?.textContent?.includes("Show stashed changes"))

  await act(async () => {
    stashes = [
      { ...stash, sha: "new", message: "New changes" },
      { ...stash, name: "stash@{1}" },
      { ...stash, name: "stash@{2}" },
    ]
    window.dispatchEvent(new window.Event("focus"))
  })
  assert.ok(submenu() === open, "the same submenu stays open")
  assert.ok(
    open.textContent?.includes("stash@{1}"),
    "the open stash is renumbered",
  )
  assert.ok(stashTrigger(1) === first, "first occurrence keeps its trigger")
  assert.ok(stashTrigger(2) === second, "second occurrence keeps its trigger")
  assert.ok(
    first.textContent.includes("stash@{1}"),
    "first trigger is renumbered",
  )
  assert.ok(
    second.textContent.includes("stash@{2}"),
    "second trigger is renumbered",
  )
}

async function testCompactToolbar() {
  const more = window.document.querySelector<TestElement>(
    '[aria-label="More graph actions"]',
  )!
  const sheet = () =>
    window.document.querySelector<TestElement>('[data-slot="sheet-content"]')
  const title = () =>
    sheet()?.querySelector('[data-slot="sheet-title"]')?.textContent
  const pageButton = (label: string) =>
    [...sheet()!.querySelectorAll("button")].find(
      (button) => button.textContent === label,
    )!

  await act(async () => more.click())
  assert.equal(sheet()?.dataset.state, "open")
  assert.equal(title(), "Graph")
  await act(async () => pageButton("Stashes1").click())
  assert.equal(title(), "Stashes")
  const stashRow = sheet()!.querySelector<TestElement>(
    'button[aria-haspopup="menu"]',
  )!
  await act(async () => stashRow.dispatchEvent(pointer("pointerdown", "touch")))
  await act(async () => stashRow.dispatchEvent(pointer("click", "touch")))
  const item = [
    ...window.document.querySelectorAll<TestElement>('[role="menuitem"]'),
  ].find((element) => element.textContent === "Show stashed changes")!
  assert.ok(item)
  assert.equal(sheet()?.dataset.state, "open")
  assert.equal(title(), "Stashes")
  await act(async () => item.click())
  assert.ok(!sheet(), "selecting a stash action closes the sheet")

  const style = document.createElement("style")
  // Radix waits for animationend only when the closed sheet has an animation.
  style.textContent =
    '[data-slot="sheet-content"][data-state="closed"] { animation-name: exit; }'
  document.head.append(style)
  await act(async () => more.click())
  assert.equal(title(), "Graph")
  await act(async () => pageButton("View").click())
  assert.equal(title(), "View")
  await act(async () =>
    sheet()!.querySelector<TestElement>('[data-slot="sheet-close"]')!.click(),
  )
  assert.equal(sheet()?.dataset.state, "closed")
  assert.equal(title(), "View")
  await act(async () =>
    sheet()!.dispatchEvent(
      new window.AnimationEvent("animationend", { animationName: "exit" }),
    ),
  )
  assert.ok(!sheet(), "the sheet unmounts when the exit animation ends")
}

function pointer(type: string, pointerType: string, clientY = 0) {
  return new window.PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    clientY,
    isPrimary: true,
    pointerType,
    detail: 1,
  })
}

const phoneViewport = Object.assign(new window.EventTarget(), {
  height: 844,
  offsetTop: 0,
})

async function testPhoneMenuSheet(row: TestElement) {
  const { repositoryReferencesOptions } =
    await import("../use-repository-references")
  assert.ok(
    client
      .getQueryCache()
      .find(repositoryReferencesOptions(graphPath))
      ?.isActive(),
  )
  const sheet = () =>
    window.document.querySelector<TestElement>('[data-slot="sheet-content"]')
  const title = () =>
    sheet()!.querySelector('[data-slot="sheet-title"]')!.textContent
  const shown = (label: string) =>
    [...sheet()!.querySelectorAll<TestElement>("button")].find(
      (button) => !button.closest("[hidden]") && button.textContent === label,
    )!
  const style = (property: string) => sheet()!.style.getPropertyValue(property)

  const color = row.style.getPropertyValue("--commit-ref-color")
  assert.ok(color)
  const close = () =>
    act(async () =>
      sheet()!.querySelector<TestElement>('[data-slot="sheet-close"]')!.click(),
    )
  const hold = async (element: TestElement) => {
    await act(async () =>
      element.dispatchEvent(pointer("pointerdown", "touch")),
    )
    await act(async () => jest.advanceTimersByTime(550))
    assert.ok(sheet())
    await act(async () => element.dispatchEvent(pointer("pointerup", "touch")))
  }

  jest.useFakeTimers()
  const timer = spyOn(window, "setTimeout").mockImplementation(
    (callback, delay, ...args) => setTimeout(() => callback(...args), delay),
  )
  const clearTimer = spyOn(window, "clearTimeout").mockImplementation(
    (handle) => clearTimeout(handle),
  )
  try {
    const grid = row.closest(".commit-graph-scroll")!
    await act(async () => {
      grid.scrollTop = 1
      grid.dispatchEvent(new window.Event("scroll"))
    })
    await act(async () => row.dispatchEvent(pointer("pointerdown", "touch")))
    await act(async () => jest.advanceTimersByTime(720))
    assert.equal(Boolean(window.document.querySelector('[role="menu"]')), false)
    assert.equal(Boolean(sheet()), false)
    await act(async () => row.dispatchEvent(pointer("pointerup", "touch")))

    await hold(row)
    assert.equal(row.getAttribute("aria-selected"), "false")
    assert.equal(style("--commit-ref-color"), color)
    await act(async () => shown("Copy").click())
    await act(async () => shown("SHA").click())
    await waitUntil(() => sheet() === null)

    const chip = row.querySelector<TestElement>(".commit-ref-branch")!
    await hold(chip)
    await act(async () => chip.dispatchEvent(pointer("click", "touch")))
    assert.equal(chip.getAttribute("aria-pressed"), "false")
    await close()
  } finally {
    clearTimer.mockRestore()
    timer.mockRestore()
    jest.useRealTimers()
  }

  await act(async () =>
    row.querySelector<TestElement>('[aria-label="Show 1 more ref"]')!.click(),
  )
  assert.ok(sheet(), "the overflow opens as a sheet")
  assert.equal(style("--commit-ref-color"), color)
  assert.equal(window.document.querySelector('[role="menu"]'), null)
  const folded = () =>
    sheet()!.querySelector<TestElement>('button[aria-label="folded"]')!
  assert.equal(folded().getAttribute("aria-haspopup"), "dialog")

  await act(async () => folded().click())
  assert.ok(folded().closest("[hidden]"), "the branch menu replaces the list")
  assert.ok(title().includes("folded"))
  await act(async () => shown("Merge into").click())
  assert.equal(title(), "Merge into")
  await act(
    async () =>
      new Promise<void>((done) => requestAnimationFrame(() => done())),
  )
  const field = sheet()!.querySelector<TestElement>(
    'input[aria-label="Search"]',
  )!
  assert.notEqual(
    window.document.activeElement,
    field,
    "a touch screen opens the picker without raising the keyboard",
  )
  const pickerRows = () =>
    [
      ...sheet()!.querySelectorAll<TestElement>(
        "button:not([aria-label='Back']) > span.flex-col",
      ),
    ].filter((rowText) => !rowText.closest("[hidden]"))
  assert.ok(pickerRows().length > 0)
  assert.ok(
    pickerRows().every((rowText) => rowText.children.length === 2),
    "every picker row keeps its second line so a late prediction can't resize the sheet",
  )

  await act(async () => {
    phoneViewport.dispatchEvent(new window.Event("resize"))
    field.focus()
  })
  assert.equal(style("min-height"), "calc(min(360px, 844px) + 0px)")
  await act(async () => {
    phoneViewport.height = 400
    phoneViewport.dispatchEvent(new window.Event("resize"))
  })
  assert.equal(style("max-height"), "calc(min(85dvh, 400px) + 444px)")
  assert.equal(
    style("min-height"),
    "calc(min(360px, 400px) + 444px)",
    "the sheet keeps its height above the keyboard",
  )
  assert.equal(style("padding-bottom"), "444px")
  await act(async () => field.blur())
  assert.equal(
    style("padding-bottom"),
    "",
    "leaving the field drops the keyboard pad",
  )
  await act(async () => {
    phoneViewport.height = 844
    phoneViewport.dispatchEvent(new window.Event("resize"))
  })

  await act(async () =>
    sheet()!.querySelector<TestElement>('[aria-label="Back"]')!.click(),
  )
  assert.ok(title().includes("folded"))
  assert.equal(style("min-height"), "", "another page sizes itself")
  await act(async () => shown("Compare with").click())
  assert.ok(pickerRows().length > 0)
  assert.ok(pickerRows().every((rowText) => rowText.children.length === 1))
  await act(async () =>
    sheet()!.querySelector<TestElement>('[aria-label="Back"]')!.click(),
  )
  await act(async () =>
    sheet()!.querySelector<TestElement>('[aria-label="Back"]')!.click(),
  )
  assert.equal(folded().closest("[hidden]"), null)
  await act(async () => folded().click())
  await act(async () => shown("Select").click())
  await waitUntil(() => sheet() === null)

  const expand = window.document.querySelector<TestElement>(
    '[aria-label="Show details and actions"]',
  )
  if (expand) await act(async () => expand.click())
  const revert = [...window.document.querySelectorAll("button")].find(
    (button) => button.textContent === "Revert on",
  )!
  await act(async () => revert.click())
  await act(async () => sheet()!.querySelector<TestElement>("input")!.focus())
  assert.equal(style("min-height"), "calc(min(360px, 844px) + 0px)")
  await close()
  await act(async () => revert.click())
  assert.equal(style("min-height"), "")
}

async function testOverflowMenu(row: TestElement) {
  const key = (value: string) =>
    new window.KeyboardEvent("keydown", { bubbles: true, key: value })
  const entry = () =>
    window.document.querySelector<TestElement>(
      '[role="menuitem"][aria-label="folded"]',
    )
  const more = row.querySelector<TestElement>('[aria-label="Show 1 more ref"]')!
  await act(async () => more.dispatchEvent(pointer("pointerdown", "touch")))
  assert.equal(more.getAttribute("aria-expanded"), "false")
  await act(async () => more.dispatchEvent(pointer("pointercancel", "touch")))
  await act(async () => more.dispatchEvent(pointer("pointerdown", "pen")))
  assert.equal(more.getAttribute("aria-expanded"), "false")
  await act(async () => more.dispatchEvent(pointer("click", "pen")))
  assert.equal(more.getAttribute("aria-expanded"), "true")
  await act(async () =>
    entry()!.closest('[role="menu"]')!.dispatchEvent(key("Escape")),
  )
  await act(async () => more.dispatchEvent(key("Enter")))
  await waitUntil(
    () =>
      entry()?.querySelector(".commit-ref-worktree-count")?.textContent === "3",
  )
  assert.ok(
    entry()!.querySelector(".commit-ref-worktree"),
    "the folded branch shows its worktree marker",
  )
  const description = window.document.getElementById(
    entry()!.getAttribute("aria-describedby") ?? "",
  )
  assert.equal(
    description?.textContent,
    "Checked out at folded. 2 changed, 1 untracked",
    "the folded branch describes its worktree and changes",
  )
  await act(async () =>
    entry()!.closest('[role="menu"]')!.dispatchEvent(key("Escape")),
  )
  assert.ok(!window.document.querySelector('[role="menu"]'))
  await waitUntil(() => window.document.activeElement === more)
}

function spoken(node: TestElement["childNodes"][number]) {
  if (!(node instanceof window.Element)) return node.textContent ?? ""
  if (node.getAttribute("aria-hidden") === "true") return ""
  return [...node.childNodes].map<string>(spoken).join(" ")
}

function heard(element: TestElement) {
  const description = window.document.getElementById(
    element.getAttribute("aria-describedby") ?? "",
  )
  return [
    element.getAttribute("aria-label"),
    description && spoken(description).replace(/\s+/g, " ").trim(),
  ]
}

async function testChipTypeahead(row: TestElement) {
  const key = (value: string) =>
    new window.KeyboardEvent("keydown", { bubbles: true, key: value })
  const name = `${wideWorktree.branch}, checked out here and in the ${copyWorktree.name} worktree`
  const chip = row.querySelector<TestElement>(`button[aria-label="${name}"]`)!
  await waitUntil(() => Boolean(chip.querySelector(".commit-ref-pull-request")))
  assert.ok(
    chip.querySelector(".commit-ref-remote-state + .commit-ref-pull-request"),
    "the remote state sits beside the branch name, ahead of the pull request",
  )
  const status = [
    `${wideWorktree.name} is the worktree shown here`,
    `${copyWorktree.name}: Currently rebasing, 1 changed`,
    `Pull request #1 Open: ${pullRequest.title}`,
    `origin/${wideWorktree.branch}: 2 ahead`,
  ].join(". ")
  assert.deepEqual(heard(chip), [name, status], "status before focus")
  await act(async () => chip.focus())
  assert.ok(window.document.querySelector('[role="tooltip"]'))
  const tooltip = [
    `origin/${wideWorktree.branch}: 2 ahead`,
    "Pull request #1 Open",
    pullRequest.title,
    `${wideWorktree.name} is the worktree shown here`,
    `${copyWorktree.name}: Currently rebasing · 1 changed`,
  ].join(" ")
  assert.deepEqual(heard(chip), [name, tooltip], "tooltip alone on focus")
  await act(async () => chip.dispatchEvent(key("Escape")))
  assert.ok(!window.document.querySelector('[role="tooltip"]'))
  assert.equal(window.document.activeElement, chip)
  assert.deepEqual(heard(chip), [name, status], "status after Escape")
  await act(async () => chip.blur())
  for (const [label, tooltip] of [
    [`Show the changes in ${stash.message}, ${stash.name}`, "on feature"],
    ["The stray worktree", "out"],
    ["The loose worktree", ""],
  ]) {
    const other = window.document.querySelector<TestElement>(
      `button[aria-label="${label}"]`,
    )!
    await act(async () => other.focus())
    assert.equal(heard(other)[1], tooltip, label)
    await act(async () => other.blur())
  }
  await act(async () =>
    chip
      .querySelector(".commit-ref-worktree-count")!
      .dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true })),
  )
  const worktreeMenu =
    window.document.querySelector<TestElement>('[role="menu"]')!
  assert.ok(
    worktreeMenu.textContent.includes("This worktree"),
    "the change count opens its worktree's menu",
  )
  await act(async () => worktreeMenu.dispatchEvent(key("Escape")))
  assert.equal(
    window.document.querySelectorAll(
      'button[aria-label="The stray worktree"] svg',
    ).length,
    1,
    "a worktree without a branch shows one icon",
  )
  await act(async () =>
    row.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true })),
  )
  const menu = window.document.querySelector<TestElement>('[role="menu"]')!
  for (const character of "fo") {
    await act(async () =>
      window.document.activeElement!.dispatchEvent(key(character)),
    )
  }
  await waitUntil(
    () =>
      window.document.activeElement?.getAttribute("aria-label") === "folded",
  )
  await act(async () => menu.dispatchEvent(key("Escape")))
  assert.ok(!window.document.querySelector('[role="menu"]'))
}

async function testMenus(
  branchChip: TestElement,
  rangeRows: TestElement[],
  refresh: () => void,
) {
  const key = (value: string, shiftKey = false) =>
    new window.KeyboardEvent("keydown", { bubbles: true, key: value, shiftKey })
  const open = (element: TestElement) =>
    act(async () => {
      element.dispatchEvent(
        new window.MouseEvent("contextmenu", { bubbles: true }),
      )
    })
  const menu = (depth: number) =>
    window.document.querySelectorAll('[role="menu"]')[depth]!
  const items = (depth: number) =>
    [...menu(depth).querySelectorAll<TestElement>('[role="menuitem"]')].filter(
      (item) => item.closest('[role="menu"]') === menu(depth),
    )
  const labels = (depth: number) => items(depth).map((item) => item.textContent)
  const expand = async (depth: number, label: string) => {
    const trigger = items(depth).find((item) => item.textContent === label)
    assert.equal(trigger?.getAttribute("aria-haspopup"), "menu", label)
    await act(async () => trigger!.dispatchEvent(key("ArrowRight")))
  }

  await open(branchChip.querySelector<TestElement>(".commit-ref-worktree")!)
  assert.ok(menu(0).textContent.includes("This worktree"))
  assert.ok(labels(0).includes("Stage and commit"))
  assert.ok(!labels(0).includes("Worktree feature"))
  featureDetached = true
  await act(async () => window.dispatchEvent(new window.Event("focus")))
  await waitUntil(() => !branchChip.querySelector(".commit-ref-worktree"))
  assert.ok(
    menu(0).textContent.includes("This worktree"),
    "a worktree that a refresh moved off its branch is still the one the menu leads with",
  )
  assert.ok(labels(0).includes("Stage and commit"))
  await expand(0, "Branch feature")
  assert.ok(menu(1).textContent.includes("This branch"))
  assert.ok(labels(1).includes("Copy name"))
  await act(async () => menu(1).dispatchEvent(key("Escape")))
  if (menu(0)) await act(async () => menu(0).dispatchEvent(key("Escape")))
  featureDetached = false
  await act(async () => window.dispatchEvent(new window.Event("focus")))
  await waitUntil(() =>
    Boolean(branchChip.querySelector(".commit-ref-worktree")),
  )

  await open(branchChip.querySelector<TestElement>(".commit-ref-worktree")!)
  assert.ok(menu(0).textContent.includes("This worktree"))
  featureRemoved = true
  await act(async () => window.dispatchEvent(new window.Event("focus")))
  await waitUntil(() => !window.document.querySelector('[role="menu"]'))
  featureRemoved = false
  await act(async () => window.dispatchEvent(new window.Event("focus")))
  await waitUntil(() =>
    Boolean(branchChip.querySelector(".commit-ref-worktree")),
  )

  await open(branchChip)
  assert.ok(labels(0).includes("Copy name"))
  assert.ok(menu(0).textContent.includes("This branch"))
  assert.ok(labels(0).includes("Check outChecked out in feature"))
  assert.ok(labels(0).includes("Delete branchChecked out in feature"))
  assert.ok(!labels(0).includes("Stage and commit"))
  assert.ok(!labels(0).includes("Show diff"))
  await expand(0, "Worktree feature")
  assert.ok(menu(1).textContent.includes("This worktree"))
  assert.ok(labels(1).includes("Stage and commit"))
  await act(async () => menu(1).dispatchEvent(key("ArrowLeft")))
  await expand(0, "Commit commit-1")
  assert.ok(labels(1).includes("Show diff"))
  assert.ok(!labels(1).includes("Check out (detached)"))
  assert.ok(!labels(1).includes("Copy name"))
  await act(async () => menu(1).dispatchEvent(key("Escape")))
  if (menu(0)) await act(async () => menu(0).dispatchEvent(key("Escape")))

  const [tip, clicked, base] = rangeRows
  await act(async () => tip.dispatchEvent(key("Enter")))
  await act(async () => base.dispatchEvent(key("Enter", true)))
  const mergeHere = (depth: number) =>
    labels(depth).some((label) => label.startsWith("Merge into this branch"))
  await open(branchChip.querySelector<TestElement>(".commit-ref-worktree")!)
  assert.ok(!mergeHere(0), "a worktree's menu has no selection actions")
  await expand(0, "Branch feature")
  assert.ok(mergeHere(1), "the nested branch keeps its selection actions")
  await act(async () => menu(1).dispatchEvent(key("Escape")))
  if (menu(0)) await act(async () => menu(0).dispatchEvent(key("Escape")))
  await act(async () => tip.dispatchEvent(key("Enter")))
  await act(async () => base.dispatchEvent(key("Enter", true)))
  await open(clicked)
  assert.ok(
    rangeRows.every((row) => row.getAttribute("aria-selected") === "true"),
  )
  assert.ok(menu(0).textContent.includes("These 3 commits"))
  assert.ok(labels(0).includes("Select only this commit"))
  assert.ok(labels(0).includes("Show combined diff"))
  assert.ok(labels(0).includes("Copy tip SHA"))
  await expand(0, "Commit commit-1")
  assert.ok(menu(1).textContent.includes("This commit"))
  assert.ok(menu(1).textContent.includes("Subject 1"))
  assert.ok(labels(1).includes("Show diff"))
  await expand(1, "Copy")
  assert.deepEqual(labels(2), ["SHA", "Subject"])

  const handled = new window.KeyboardEvent("keydown", {
    key: "Escape",
    cancelable: true,
  })
  handled.preventDefault()
  await act(async () => window.dispatchEvent(handled))
  assert.ok(
    rangeRows.every((row) => row.getAttribute("aria-selected") === "true"),
  )

  await act(async () => menu(2).dispatchEvent(key("ArrowLeft")))
  await act(async () => menu(1).dispatchEvent(key("ArrowLeft")))
  const branch = (name: string) =>
    items(1).find((item) => item.textContent.startsWith(name))
  const release = () => branch("release")
  await expand(0, "Merge into")
  await waitUntil(() => Boolean(branch("tangled")))
  assert.deepEqual(predictionRequests, [])
  assert.ok(
    items(1).every((item) => !item.hasAttribute("data-disabled")),
    "a predicted merge conflict leaves the destination to the dialog",
  )
  await act(async () => menu(1).dispatchEvent(key("ArrowLeft")))
  await expand(0, "Revert on")
  if (testingPredictionQueue) {
    await waitUntil(() => Boolean(branch("moving")))
    assert.equal(items(1).length, 4)
    assert.deepEqual(
      [...pendingPredictions.keys()],
      ["release-tip", "shipped-tip"],
    )
    assert.ok(items(1).every((item) => !item.hasAttribute("data-disabled")))

    await act(async () => menu(1).dispatchEvent(key("m")))
    assert.equal(items(1).length, 1)
    assert.ok(branch("moving"))
    await act(async () => pendingPredictions.get("release-tip")!())
    assert.deepEqual(
      [...pendingPredictions.keys()],
      ["release-tip", "shipped-tip", "moving-tip"],
    )

    await act(async () => menu(1).dispatchEvent(key("Backspace")))
    assert.ok(branch("tangled"))
    await act(async () => menu(1).dispatchEvent(key("ArrowLeft")))
    await waitUntil(() => !menu(1))
    await act(async () => pendingPredictions.get("moving-tip")!())
    assert.equal(predictionRequests.length, 3)

    await expand(0, "Revert on")
    await waitUntil(() => pendingPredictions.has("tangled-tip"))
    assert.equal(predictionRequests.length, 4)
    await act(async () => {
      pendingPredictions.get("shipped-tip")!()
      pendingPredictions.get("tangled-tip")!()
    })
    assert.ok(branch("shipped")?.hasAttribute("data-disabled"))
    return
  }
  await waitUntil(
    () => branch("tangled")?.hasAttribute("data-disabled") ?? false,
  )
  assert.equal(
    branch("shipped")?.getAttribute("data-disabled"),
    "",
    "a revert that changes nothing is unavailable",
  )
  assert.ok(
    branch("shipped")!.textContent.includes(
      "shipped doesn't have one of these changes",
    ),
  )
  assert.ok(branch("tangled")!.textContent.includes("conflicts in a.txt"))
  assert.ok(
    !release()!.hasAttribute("data-disabled"),
    "a pending prediction keeps the branch available",
  )
  assert.ok(!branch("moving")!.hasAttribute("data-disabled"))
  branchTips.set("moving", "moving-moved")
  await act(async () => refresh())
  await waitUntil(
    () => branch("moving")?.hasAttribute("data-disabled") ?? false,
  )
  assert.ok(
    branch("moving")!.textContent.includes("conflicts in a.txt"),
    "a branch that moves under the same name is predicted again",
  )
  await act(async () => release()!.click())
  const dialog = () => window.document.querySelector('[role="alertdialog"]')
  await waitUntil(() => Boolean(dialog()))
  assert.ok(dialog()!.textContent.includes("Revert 3 commits on release"))
  assert.ok(
    dialog()!.classList.contains(
      "max-md:top-[calc(var(--titlebar-height)+1rem)]",
    ),
  )
  assert.ok(
    dialog()!.classList.contains(
      "max-md:max-h-[calc(100%-var(--titlebar-height)-2rem)]",
    ),
  )
}

async function testRefresh() {
  const draw =
    shortRunRefresh ?
      spyOn(await import("../commit-graph-canvas"), "drawCommitGraph")
    : null
  const { CommitGraphPanel } = await import("../commit-graph-panel")
  const { TooltipProvider } =
    await import("@workspace/shadcn/components/tooltip")
  let active = false
  const props = {
    api: {
      get isActive() {
        return active
      },
      id: "app",
      onDidVisibilityChange: () => ({ dispose() {} }),
      updateParameters() {},
    },
    containerApi: {},
    params: {
      name: "app",
      path: graphPath,
      userPreferences: {
        collapseUnmarked:
          shortRunRefresh ||
          clickDuringCollapsedRefresh ||
          defaultBranchChip ||
          (filtered && mode !== "filtered"),
      },
    },
  } as unknown as IDockviewPanelProps<GraphPanelParams>
  function send(
    stream: number,
    index: number,
    message: ReturnType<typeof batch> | typeof done,
  ) {
    Reflect.get(window, "__TAURI_INTERNALS__").runCallback(streams[stream].id, {
      index,
      message,
    })
  }
  const grid = () =>
    window.document.querySelector<TestElement>(".commit-graph-scroll")!
  let width =
    (
      testingCompactToolbar ||
      mode.startsWith("touch-hold-narrow") ||
      mode === "touch-during-scroll"
    ) ?
      719
    : 720
  if (
    mode === "resize" ||
    testingCompactToolbar ||
    testingTouch ||
    phoneMenus
  ) {
    Object.defineProperty(window.HTMLElement.prototype, "clientWidth", {
      get: () => width,
    })
  }
  let resize: () => void
  if (mode === "resize") {
    globalThis.ResizeObserver = class extends window.ResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        super()
        resize = () => callback([], this)
      }
    }
  }
  const scrollTo = (top: number) =>
    act(async () => {
      grid().scrollTop = top
      grid().dispatchEvent(new window.Event("scroll"))
    })
  const row = (subject: number) =>
    [...grid().querySelectorAll("article")].find((row) =>
      row.textContent.includes(`Subject ${subject}AAda`),
    )
  const key = (value: string) =>
    new window.KeyboardEvent("keydown", { bubbles: true, key: value })
  const refresh = () =>
    container
      .querySelector<HTMLButtonElement>('[aria-label="Refresh graph"]')!
      .click()
  const resolutionQueries = new Map<
    string,
    ReturnType<typeof window.matchMedia>
  >()
  const matchMedia = window.matchMedia.bind(window)
  window.matchMedia = (media) => {
    const query = matchMedia(media)
    if (media.startsWith("(resolution:")) resolutionQueries.set(media, query)
    if (phoneMenus && media === "(pointer: coarse)") {
      Object.defineProperty(query, "matches", { value: true })
    }
    return query
  }
  if (phoneMenus) {
    window.happyDOM.setViewport({ width: 720, height: 844 })
    Object.defineProperty(window, "visualViewport", { value: phoneViewport })
  }

  await act(async () => {
    root.render(
      <GraphWindow>
        <TooltipProvider>
          <CommitGraphPanel {...props} />
        </TooltipProvider>
      </GraphWindow>,
    )
  })
  if (draw) {
    const edges = () => draw.mock.calls.at(-1)?.[0].squashMergeEdges
    await act(async () => {
      send(0, 0, batch(0, 12))
      send(0, 1, done)
    })
    await waitUntil(() => Boolean(edges()?.length))
    assert.ok(row(1))
    assert.ok(row(2))
    await scrollTo(REFS_ROW_HEIGHT + 40)
    await act(async () => refresh())
    await act(async () => {
      send(1, 0, batch(0, 12))
      send(1, 1, done)
    })
    assert.equal(row(1), undefined)
    assert.equal(row(2), undefined)
    assert.deepEqual(
      edges()?.map(({ branchY, targetY }) => [branchY, targetY]),
      [
        [
          32 + REFS_ROW_HEIGHT + 8,
          32 + REFS_ROW_HEIGHT + 32 + REFS_ROW_HEIGHT / 2,
        ],
      ],
    )
    assert.equal(grid().scrollTop, REFS_ROW_HEIGHT + 31)
    draw.mockRestore()
    return
  }
  if (clickDuringRefresh) {
    const rowHeight = clickDuringCollapsedRefresh ? REFS_ROW_HEIGHT : 32
    await act(async () => {
      send(0, 0, batch(0, 20))
      send(0, 1, done)
    })
    await scrollTo(rowHeight * 5)
    const clientY = 32 + rowHeight * 5 + 10
    await act(async () =>
      row(10)!.dispatchEvent(pointer("pointerdown", "mouse", clientY)),
    )
    await act(async () => refresh())
    await act(async () => {
      send(1, 0, batch(-3, 23))
      send(1, 1, done)
    })
    assert.equal(grid().scrollTop, rowHeight * 8)
    await act(async () =>
      window.dispatchEvent(pointer("pointerup", "mouse", clientY)),
    )
    assert.deepEqual(
      [...grid().querySelectorAll('article[aria-selected="true"]')].map(
        (article) => article.textContent.match(/Subject (-?\d+)AAda/)?.[1],
      ),
      ["10"],
    )
    return
  }
  if (dragDuringRefresh) {
    const selectedSubjects = () =>
      [...grid().querySelectorAll('article[aria-selected="true"]')].map(
        (article) => article.textContent.match(/Subject (-?\d+)AAda/)?.[1],
      )
    await act(async () => {
      send(0, 0, batch(0, 20))
      send(0, 1, done)
    })
    Object.assign(grid(), {
      getBoundingClientRect: () => new window.DOMRect(0, 0, 720, 360),
    })
    await scrollTo(32 * 5)
    const rowY = (subject: number) => 32 + 32 * (subject - 5) + 10
    const focus = dragDuringShrinkingRefresh ? 12 : 11
    const dragged =
      dragDuringShrinkingRefresh ? ["10", "11", "12"] : ["10", "11"]
    await act(async () =>
      row(10)!.dispatchEvent(pointer("pointerdown", "mouse", rowY(10))),
    )
    await act(async () =>
      window.dispatchEvent(pointer("pointermove", "mouse", rowY(focus))),
    )
    await act(async () => refresh())
    await act(async () => {
      send(1, 0, dragDuringShrinkingRefresh ? batch(8, 12) : batch(-3, 23))
      send(1, 1, done)
    })
    if (!dragDuringShrinkingRefresh) assert.equal(grid().scrollTop, 32 * 8)
    assert.deepEqual(selectedSubjects(), dragged)
    if (dragDuringShrinkingRefresh) {
      await act(async () => refresh())
      await act(async () => {
        send(2, 0, batch(11, 9))
        send(2, 1, done)
      })
      assert.deepEqual(selectedSubjects(), [])
    }
    await act(async () =>
      window.dispatchEvent(pointer("pointerup", "mouse", rowY(focus))),
    )
    assert.deepEqual(
      selectedSubjects(),
      dragDuringShrinkingRefresh ? [] : dragged,
    )
    return
  }
  if (
    chipVisibilityAnchor ||
    lateUpstream ||
    lateRemotes ||
    defaultBranchChip
  ) {
    const button = (label: string) =>
      [...window.document.querySelectorAll("button")].find(
        (element) => element.textContent === label,
      )!
    const toggleView = () =>
      act(async () =>
        [...window.document.querySelectorAll("button")]
          .find((element) => element.textContent.startsWith("View"))!
          .click(),
      )
    const toggleLocalBranches = async () => {
      await toggleView()
      await act(async () =>
        window.document
          .querySelector<TestElement>("#graph-view-branch")!
          .click(),
      )
      await toggleView()
    }
    if (lateUpstream) {
      await toggleLocalBranches()
      await act(async () => {
        send(0, 0, batch(0, 20))
        send(0, 1, done)
      })
      assert.equal(row(6)!.style.transform, `translateY(${6 * 32}px)`)
      await act(async () =>
        lateBranchStatus.resolve([
          { ...tracked, branch: "local", upstream: "origin/other" },
        ]),
      )
      assert.ok(row(5)!.textContent.includes("origin/local"))
      assert.equal(
        row(6)!.style.transform,
        `translateY(${5 * 32 + REFS_ROW_HEIGHT}px)`,
      )
      return
    }
    if (lateRemotes) {
      await toggleLocalBranches()
      await act(async () => {
        send(0, 0, batch(0, 20))
        send(0, 1, done)
      })
      assert.equal(row(6)!.style.transform, `translateY(${6 * 32}px)`)
      await act(async () =>
        lateRepository.resolve({
          currentBranch: "main",
          defaultBranch: "refs/heads/main",
          defaultBranchOverride: null,
          headSha: "commit-0",
          isDetached: false,
          isDirty: false,
          pendingOperation: null,
          remote: null,
          remotes: [],
        }),
      )
      assert.ok(row(5)!.textContent.includes("origin/local"))
      assert.equal(
        row(6)!.style.transform,
        `translateY(${5 * 32 + REFS_ROW_HEIGHT}px)`,
      )
      return
    }
    if (defaultBranchChip) {
      await toggleLocalBranches()
      await act(async () => {
        send(0, 0, batch(0, 20))
        send(0, 1, done)
      })
      assert.equal(row(5), undefined)
      await toggleView()
      const picker = window.document.querySelector("select")!
      await act(async () => {
        picker.value = ""
        picker.dispatchEvent(new window.Event("change", { bubbles: true }))
      })
      await waitUntil(() => defaultBranchOverride === null && !picker.disabled)
      assert.ok(row(5)?.textContent.includes("origin/main"))
      await act(async () => {
        send(1, 0, batch(0, 20))
        send(1, 1, done)
      })
      await toggleView()
      await toggleLocalBranches()
      const chip = () =>
        [...row(5)!.querySelectorAll<TestElement>("button[aria-pressed]")].find(
          (element) => element.textContent === "origin/main",
        )!
      await act(async () => chip().click())
      assert.equal(chip().getAttribute("aria-pressed"), "true")
      await act(async () => chip().click())
      assert.equal(chip().getAttribute("aria-pressed"), "false")
      await act(async () =>
        container
          .querySelector<HTMLButtonElement>('[aria-label="Search the graph"]')!
          .click(),
      )
      const field = window.document.querySelector<TestElement>(
        '[aria-label="Search refs and commits"]',
      )!
      await act(async () => {
        field.focus()
        Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          "value",
        )!.set!.call(field, "origin/main")
        field.dispatchEvent(new window.Event("input", { bubbles: true }))
      })
      const hit = () =>
        window.document.querySelector<TestElement>("[cmdk-item]")
      await waitUntil(() => Boolean(hit()))
      await act(async () => hit()!.click())
      assert.equal(chip().getAttribute("aria-pressed"), "true")
      return
    }
    await act(async () => {
      send(0, 0, batch(0, 100))
      send(0, 1, done)
    })
    await scrollTo(30 * REFS_ROW_HEIGHT + 7)
    await toggleLocalBranches()
    assert.equal(grid().scrollTop, 30 * 32 + 7)
    await toggleLocalBranches()
    assert.equal(grid().scrollTop, 30 * REFS_ROW_HEIGHT + 7)
    await toggleView()
    await act(async () => button("Gone").click())
    await toggleView()
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Show every commit"]')!
        .click(),
    )
    await scrollTo(30 * 32 + 7)
    await toggleView()
    await act(async () => button("None").click())
    assert.equal(grid().scrollTop, 30 * REFS_ROW_HEIGHT + 7)
    return
  }
  if (mode === "search-shortcut") {
    const pressFind = async () => {
      const mac = window.navigator.userAgent.includes("Macintosh")
      const event = new window.KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "f",
        metaKey: mac,
        ctrlKey: !mac,
      })
      await act(async () => {
        window.document.body.dispatchEvent(event)
      })
      return event.defaultPrevented
    }
    const field = () =>
      window.document.querySelector('[aria-label="Search refs and commits"]')
    assert.equal(await pressFind(), false)
    assert.equal(field(), null)
    active = true
    const dialog = window.document.createElement("div")
    dialog.dataset.slot = "dialog-content"
    dialog.dataset.state = "open"
    window.document.body.append(dialog)
    assert.equal(await pressFind(), false)
    assert.equal(field(), null)
    dialog.remove()
    assert.equal(await pressFind(), true)
    assert.ok(field())
    return
  }
  if (testingTouch) {
    await act(async () => send(0, 0, batch(0, 12)))
    const rows = [...grid().querySelectorAll("article")]
    const commits = rows.slice(0, 3)
    const [first, middle, last] = commits
    const pressed = touchOutsideRange ? rows[4] : middle
    const touch = (type: string, clientY = 0) =>
      act(async () => pressed.dispatchEvent(pointer(type, "touch", clientY)))
    const selected = () =>
      commits.map((commit) => commit.getAttribute("aria-selected") === "true")
    const sheet = () => container.querySelector('[aria-label="Selection"]')
    const menu = () => window.document.querySelector('[role="menu"]')
    jest.useFakeTimers()
    const timer = spyOn(window, "setTimeout").mockImplementation(
      (callback, delay, ...args) => setTimeout(() => callback(...args), delay),
    )
    const clearTimer = spyOn(window, "clearTimeout").mockImplementation(
      (handle) => clearTimeout(handle),
    )
    try {
      if (mode === "touch-tap" || mode === "touch-drag") {
        await touch("pointerdown")
        assert.deepEqual(selected(), [false, false, false])
        if (mode === "touch-drag") await touch("pointermove", 8)
        await touch("pointerup")
        assert.deepEqual(selected(), [false, mode === "touch-tap", false])
        return
      }
      if (mode === "touch-during-scroll") {
        await scrollTo(1)
        await touch("pointerdown")
        await act(async () => jest.advanceTimersByTime(200))
        await touch("pointerup")
        assert.deepEqual(selected(), [false, false, false])
        assert.equal(sheet(), null)
        return
      }
      if (touchWithBranch) {
        const hashLine = (row: TestElement) => {
          const hashes = row.querySelectorAll("code")
          assert.equal(hashes.length, 1)
          assert.equal(hashes[0].textContent, "commit-")
          return hashes[0].parentElement!
        }
        assert.ok(hashLine(first).querySelector(".commit-ref-branch"))
        assert.ok(hashLine(middle).querySelector("time"))
        const branch = first.querySelector<TestElement>(".commit-ref-branch")!
        await act(async () => branch.dispatchEvent(pointer("click", "mouse")))
        assert.equal(branch.getAttribute("aria-pressed"), "true")
        await touch("pointerdown")
        await act(async () => jest.advanceTimersByTime(400))
        await touch("contextmenu")
        assert.ok(menu()?.textContent.includes("Rebase onto this commit"))
        await touch("pointerup")
        assert.equal(branch.getAttribute("aria-pressed"), "true")
        assert.deepEqual(selected(), [false, false, false])
        return
      }
      const range = [true, true, true]
      await act(async () => first.dispatchEvent(key("Enter")))
      await act(async () =>
        last.dispatchEvent(
          new window.KeyboardEvent("keydown", {
            bubbles: true,
            key: "Enter",
            shiftKey: true,
          }),
        ),
      )
      assert.deepEqual(selected(), range)
      await touch("pointerdown")
      if (mode === "touch-hold-narrow") {
        assert.ok(sheet()?.querySelector('button[aria-expanded="false"]'))
        await act(async () => jest.advanceTimersByTime(400))
        await touch("contextmenu")
        assert.equal(menu(), null)
        await act(async () => jest.advanceTimersByTime(300))
        assert.ok(
          sheet()?.querySelector(
            'button[aria-label="Collapse"][aria-expanded="true"]',
          ),
        )
        assert.equal(menu(), null)
        assert.deepEqual(settingWrites, [])
      } else if (touchOutsideRange) {
        await act(async () => jest.advanceTimersByTime(700))
        assert.ok(menu()?.textContent.includes("Rebase onto this commit"))
        assert.ok(sheet()?.querySelector('button[aria-expanded="false"]'))
      } else if (mode === "touch-hold-wide-context-menu") {
        await act(async () => jest.advanceTimersByTime(400))
        await touch("contextmenu")
        assert.ok(menu()?.textContent.includes("These 3 commits"))
      } else {
        await act(async () => jest.advanceTimersByTime(700))
        assert.ok(menu()?.textContent.includes("These 3 commits"))
      }
      await touch("pointerup")
      assert.deepEqual(selected(), range)
      if (touchOutsideRange) {
        assert.equal(pressed.getAttribute("aria-selected"), "false")
      }
      if (mode === "touch-hold-wide") {
        assert.ok(menu()?.textContent.includes("These 3 commits"))
      }
    } finally {
      clearTimer.mockRestore()
      timer.mockRestore()
      jest.useRealTimers()
    }
    return
  }
  if (testingStash) return testStashMenu()
  if (testingCompactToolbar) return testCompactToolbar()
  if (testingMenus) {
    await act(async () => send(0, 0, batch(0, 12)))
    if (movingSelection) {
      await act(async () => send(0, 1, done))
      await act(async () =>
        row(10)!.querySelector<TestElement>(".commit-ref-branch")!.click(),
      )
      const expand = container.querySelector<HTMLButtonElement>(
        '[aria-label="Show details and actions"]',
      )
      if (expand) await act(async () => expand.click())
      const revert = [...window.document.querySelectorAll("button")].find(
        (button) => button.textContent === "Revert on",
      )!
      await act(async () => revert.dispatchEvent(key("Enter")))
      const shipped = () =>
        [...window.document.querySelectorAll('[role="menuitem"]')].find(
          (item) => item.textContent.startsWith("shipped"),
        )
      await waitUntil(() => shipped()?.hasAttribute("data-disabled") === true)
      await act(async () => refresh())
      await act(async () => {
        send(1, 0, batch(0, 12))
        send(1, 1, done)
      })
      await waitUntil(() => shipped()?.hasAttribute("data-disabled") === false)
      assert.ok(
        predictionRequests.some(({ command, args }) => {
          const { base, tip, onto } = args as {
            base: string
            tip: string
            onto: string
          }
          return (
            command === "predict_revert_conflicts" &&
            base === "commit-10" &&
            tip === "commit-9" &&
            onto === "shipped-tip"
          )
        }),
      )
      return
    }
    if (phoneMenus) return testPhoneMenuSheet(row(5)!)
    await testOverflowMenu(row(5)!)
    await testChipTypeahead(row(5)!)
    const branchChip =
      row(10)!.querySelector<TestElement>(".commit-ref-branch")!
    jest.useFakeTimers()
    const timer = spyOn(window, "setTimeout").mockImplementation(
      (callback, delay, ...args) => setTimeout(() => callback(...args), delay),
    )
    try {
      await act(async () =>
        branchChip.dispatchEvent(pointer("pointerdown", "touch")),
      )
      assert.equal(branchChip.getAttribute("aria-pressed"), "false")
      await act(async () => jest.advanceTimersByTime(700))
    } finally {
      timer.mockRestore()
      jest.useRealTimers()
    }
    const menus = window.document.querySelectorAll('[role="menu"]')
    assert.equal(menus.length, 1, "a touch long-press opens only the chip menu")
    assert.ok(menus[0]!.textContent.includes("This branch"))
    await act(async () => menus[0]!.dispatchEvent(key("Escape")))
    await act(async () => branchChip.dispatchEvent(pointer("click", "mouse")))
    assert.equal(branchChip.getAttribute("aria-pressed"), "true")
    for (const utility of [
      "translucent:bg-accent",
      "translucent:aria-expanded:bg-accent",
      "translucent:[&:hover]:[&&]:bg-accent",
    ]) {
      assert.ok(branchChip.classList.contains(utility))
    }
    assert.ok(row(10)!.classList.contains("translucent:hover:bg-accent"))
    return testMenus(branchChip, [row(0)!, row(1)!, row(2)!], refresh)
  }
  if (filtered) {
    const button = (label: string) =>
      [...window.document.querySelectorAll("button")].find(
        (el) => el.textContent === label,
      )!
    const view = button("View")
    await act(async () => view.click())
    await act(async () => button(linked ? "Linked" : "Gone").click())
    await act(async () => view.click())
    if (mode === "filtered") {
      const collapse = container.querySelector(
        '[aria-label="Collapse commits nothing points at"]',
      )!
      assert.equal(collapse.getAttribute("aria-pressed"), "true")
      assert.deepEqual(settingWrites, [])
    }
  }
  await act(async () => send(0, 0, batch(0, 500)))
  assert.ok(row(0), "initial batches render before completion")
  await act(async () => send(0, 1, batch(500, 500)))
  if (mode === "resize") {
    await scrollTo(500 * 32 + 24)
    const commit = row(500)!
    assert.equal(commit.getAttribute("aria-rowindex"), "502")
    await act(async () => {
      width = 719
      resize()
    })
    assert.equal(grid().scrollTop, 500 * 32 + 24)
    assert.equal(commit.style.transform, `translateY(${500 * 32}px)`)
    assert.equal(commit.getAttribute("aria-rowindex"), "501")
    await act(async () => {
      width = 720
      resize()
    })
    assert.equal(grid().scrollTop, 500 * 32 + 24)
    assert.equal(commit.style.transform, `translateY(${500 * 32}px)`)
    assert.equal(commit.getAttribute("aria-rowindex"), "502")
    return
  }
  if (mode === "refresh") {
    const firstRow = row(1)!
    const secondRow = row(2)!
    await act(async () => firstRow.dispatchEvent(key("Enter")))
    await act(async () => {
      secondRow.dispatchEvent(
        new window.KeyboardEvent("keydown", {
          bubbles: true,
          key: "Enter",
          shiftKey: true,
        }),
      )
      secondRow.dispatchEvent(
        new window.MouseEvent("contextmenu", { bubbles: true }),
      )
    })
    const rangeMenu = document.querySelector('[role="menu"]')!
    assert.ok(rangeMenu.textContent.includes("These 2 commits"))
    assert.ok(rangeMenu.textContent.includes("Into a branch"))
    const selectOnly = [
      ...rangeMenu.querySelectorAll<HTMLDivElement>('[role="menuitem"]'),
    ].find((item) => item.textContent === "Select only this commit")!
    await act(async () => selectOnly.click())
    assert.equal(firstRow.getAttribute("aria-selected"), "false")
    assert.equal(secondRow.getAttribute("aria-selected"), "true")
    const laneCanvases = () => [...container.querySelectorAll("canvas")]
    const [first] = laneCanvases()
    const changeRatio = (ratio: number) =>
      act(async () => {
        const media = `(resolution: ${window.devicePixelRatio}dppx)`
        window.devicePixelRatio = ratio
        resolutionQueries
          .get(media)
          ?.dispatchEvent(
            new window.MediaQueryListEvent("change", { media, matches: false }),
          )
      })
    const scales = () =>
      laneCanvases().map(
        (canvas) => canvas.width / parseFloat(canvas.style.width),
      )

    assert.deepEqual(scales(), [1])
    await changeRatio(2)
    await scrollTo(25 * 32)
    assert.equal(laneCanvases()[0], first)
    assert.deepEqual(scales(), [2, 2])
    await changeRatio(1)
    assert.deepEqual(scales(), [1, 1])
  }
  const commitRowHeight = filtered ? REFS_ROW_HEIGHT : 32
  const initialTop = (filtered ? 897 * REFS_ROW_HEIGHT + 32 : 900 * 32) + 7
  const runsAbove = filtered ? 2 : 0
  const rowTop = (row: number) =>
    (row - runsAbove) * commitRowHeight + runsAbove * 32
  const refreshedTop = rowTop(1000) + 7
  await scrollTo(initialTop)
  const visible = row(900)!
  assert.ok(visible)
  await act(async () => {
    visible.dispatchEvent(key("Enter"))
    visible.dispatchEvent(
      new window.MouseEvent("contextmenu", { bubbles: true }),
    )
  })
  const openMenu = () => window.document.querySelector('[role="menu"]')
  const menu = openMenu()
  assert.ok(menu)
  assert.ok(
    [...menu.querySelectorAll('[role="menuitem"]')].some(
      (item) => item.textContent === "Select",
    ),
  )
  await act(async () => refresh())
  await act(async () => send(1, 0, batch(-200, 500)))
  await act(async () => streams[1].reject("git log failed"))
  assert.ok(container.textContent.includes("git log failed"))
  assert.ok(row(900) === visible)
  assert.equal(openMenu(), menu)

  if (linked) pullRequests = status.promise
  else if (filtered) branchStatus = status.promise
  await act(async () => refresh())
  await act(async () => send(2, 0, batch(-100, 500)))
  await act(async () => send(2, 2, done))
  assert.ok(row(900) === visible)
  assert.equal(grid().scrollTop, initialTop)
  const renamed = [gone("feature"), gone("new")]
  const resolveStatus = () =>
    act(async () => status.resolve(linked ? [pullRequest] : renamed))
  if (mode === "rename-status-first") await resolveStatus()
  assert.equal(openMenu(), menu)
  await act(async () => send(2, 1, batch(400, 600)))
  if (filtered && mode !== "rename-status-first") {
    assert.equal(
      grid().scrollTop,
      initialTop + (rename ? 0 : 100 * commitRowHeight),
    )
    assert.equal(openMenu(), menu)
    await resolveStatus()
  }
  assert.equal(grid().scrollTop, refreshedTop)
  assert.ok(row(900) === visible)
  assert.equal(openMenu(), menu)
  assert.equal(visible.getAttribute("aria-selected"), "true")
  assert.deepEqual(
    [...container.querySelectorAll("canvas")].map(
      (canvas) => canvas.style.transform,
    ),
    [`translateY(${rowTop(960)}px)`, `translateY(${rowTop(992)}px)`],
  )
  await act(async () => refresh())
  await act(async () => send(3, 0, batch(-300, 500)))
  await act(async () => {
    refresh()
    send(3, 1, done)
  })
  assert.equal(grid().scrollTop, refreshedTop)
  await act(async () => menu.dispatchEvent(key("Escape")))
  assert.ok(!openMenu())
  assert.equal(streams.length, 5)
  assert.ok(row(900) === visible)
}

async function testBrowserWindows() {
  const check = captureRepositoryCheck()
  const { sidebarProjectsOptions } =
    await import("../../workspace/use-workspace")
  let graph!: ReturnType<typeof useGraphData>
  function BrowserHarness() {
    const [error, onError] = useState<string | null>(null)
    const current = useGraphData({ onError, repoPath })
    useEffect(() => {
      graph = current
    })
    return <span>{error}</span>
  }
  const source = (offset: number) => {
    const stream = browserStreams.at(-1)!
    assert.equal(stream.offset, offset)
    return stream
  }
  const view = (offset: number, loading: boolean, hash: string) => {
    assert.equal(graph.graphOffset, offset)
    assert.equal(graph.isGraphWindowLoading, loading)
    const hashes = graph.commits.map((commit) => commit.hash)
    assert.deepEqual(hashes, [hash])
  }
  const complete = async (offset: number, hash: number) => {
    const stream = source(offset)
    await act(async () => {
      stream.send("batch", batch(hash, 1).batch)
      stream.send("done", done.done)
    })
  }

  await act(async () =>
    root.render(
      <GraphWindow>
        <BrowserHarness />
      </GraphWindow>,
    ),
  )
  const initial = fingerprintReads.length
  await act(async () => check.elapse())
  assert.equal(fingerprintReads.length, initial + 1, "browsers keep polling")
  const { queryKey } = sidebarProjectsOptions
  client.setQueryData(queryKey, [])
  await act(async () => graph.refreshWorktreeStatus())
  assert.equal(client.getQueryState(queryKey)?.isInvalidated, false)

  currentBranch = "other"
  await act(async () => graph.refreshWorktreeStatus())
  assert.equal(client.getQueryState(queryKey)?.isInvalidated, true)

  client.setQueryData(queryKey, [])
  headSha = "commit-1"
  await act(async () => graph.refreshWorktreeStatus())
  assert.equal(client.getQueryState(queryKey)?.isInvalidated, true)

  await complete(0, 0)
  await act(async () => graph.setGraphOffset(2000))
  await complete(2000, 2000)
  assert.equal(graph.graphVersion, 0)

  await act(async () => graph.refreshGraph())
  await act(async () => source(2000).send("done", done.done))
  view(2000, true, "commit-2000")
  await act(async () => source(0).send("failed", "git log failed"))
  view(2000, false, "commit-2000")
  assert.equal(container.textContent, "git log failed")

  await act(async () => graph.refreshGraph())
  const stale = source(2000)
  await act(async () => {
    graph.setGraphOffset(4000)
    stale.send("done", done.done)
  })
  await complete(4000, 4000)
  view(4000, false, "commit-4000")

  await act(async () => {
    graph.setGraphOffset(2000)
    graph.refreshGraph()
  })
  await complete(2000, 2001)
  await act(async () => graph.refreshGraph())
  await act(async () => source(2000).send("done", done.done))
  await act(async () => source(0).send("batch", batch(2, 1).batch))
  view(2000, true, "commit-2001")
  await act(async () => source(0).send("done", done.done))
  view(0, false, "commit-2")
  assert.equal(graph.graphVersion, 3)
}

async function testWorktreeSelector() {
  const { CommitGraphPanel } = await import("../commit-graph-panel")
  const { TooltipProvider } =
    await import("@workspace/shadcn/components/tooltip")
  const updates: GraphPanelParams[] = []
  const props = {
    api: {
      id: "app",
      onDidVisibilityChange: () => ({ dispose() {} }),
      updateParameters: (params: GraphPanelParams) => updates.push(params),
    },
    containerApi: {},
    params: {
      name: "app",
      path: repoPath,
      selectedCommitHashes: ["commit-1"],
    },
  } as unknown as IDockviewPanelProps<GraphPanelParams>
  const key = (value: string) =>
    new KeyboardEvent("keydown", { bubbles: true, key: value })
  const trigger = () =>
    [...container.querySelectorAll('[aria-haspopup="menu"]')].find((element) =>
      element.textContent.startsWith(mainWorktree.branch),
    )!
  const item = (name: string) =>
    [...document.querySelectorAll('[role="menuitem"]')].find((element) =>
      element.textContent.startsWith(name),
    )!

  await act(async () => {
    root.render(
      <GraphWindow>
        <TooltipProvider>
          <CommitGraphPanel {...props} />
        </TooltipProvider>
      </GraphWindow>,
    )
  })
  await waitUntil(() => Boolean(trigger()))
  const before = updates.length

  await act(async () => trigger().dispatchEvent(key("Enter")))
  await act(async () => item(mainWorktree.branch).dispatchEvent(key("Enter")))
  assert.equal(
    updates.length,
    before,
    "choosing the current worktree does nothing",
  )

  await act(async () => trigger().dispatchEvent(key("Enter")))
  await act(async () => item(worktree.branch).dispatchEvent(key("Enter")))
  assert.deepEqual(updates.slice(before), [
    { name: "app", path: worktree.path, selectedCommitHashes: [] },
  ])
}

async function renderUndoPanel() {
  const { CommitGraphPanel } = await import("../commit-graph-panel")
  const { TooltipProvider } =
    await import("@workspace/shadcn/components/tooltip")
  const { Toaster } = await import("@workspace/shadcn/components/sonner")
  let setParams!: (params: GraphPanelParams) => void
  const api = {
    id: "app",
    onDidVisibilityChange: () => ({ dispose() {} }),
    updateParameters: (params: GraphPanelParams) => setParams(params),
  } as unknown as IDockviewPanelProps<GraphPanelParams>["api"]
  function Panel() {
    const [params, update] = useState<GraphPanelParams>({
      name: "app",
      path: repoPath,
    })
    useEffect(() => {
      setParams = update
    }, [update])
    return (
      <CommitGraphPanel
        api={api}
        containerApi={
          {} as IDockviewPanelProps<GraphPanelParams>["containerApi"]
        }
        params={params}
      />
    )
  }
  const key = (value: string) =>
    new KeyboardEvent("keydown", { bubbles: true, key: value })
  const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (element) =>
        element.getAttribute("aria-label") === label ||
        element.textContent === label,
    )
  const trigger = () =>
    [...container.querySelectorAll('[aria-haspopup="menu"]')].find((element) =>
      element.textContent.startsWith(mainWorktree.branch),
    )
  const item = (name: string) =>
    [...document.querySelectorAll('[role="menuitem"]')].find((element) =>
      element.textContent.startsWith(name),
    )!
  const reads = (path: string) =>
    graphReads.filter((read) => read === path).length
  const statusRefreshes = (path: string) =>
    statusReads.filter((read) => read === path).length

  await act(async () => {
    root.render(
      <GraphWindow>
        <TooltipProvider>
          <Toaster />
          <Panel />
        </TooltipProvider>
      </GraphWindow>,
    )
  })
  const fastForward = "Fast-forward branches to the default branch"
  const toastText = () =>
    document.querySelector("[data-sonner-toast]")?.textContent ?? ""
  const completeFastForward = async () => {
    await waitUntil(() => button(fastForward)?.textContent === "1")
    await act(async () => button(fastForward)!.click())
    await waitUntil(() => !button("Fast-forward")?.disabled)
    await act(async () => button("Fast-forward")!.click())
  }
  const switchWorktree = async () => {
    await waitUntil(() => Boolean(trigger()))
    await act(async () => trigger()!.dispatchEvent(key("Enter")))
    await act(async () => item(worktree.branch).dispatchEvent(key("Enter")))
    await waitUntil(() => reads(worktree.path) === 1)
    assert.ok(button("Undo"), "switching worktrees keeps the undo toast")
  }
  return {
    button,
    completeFastForward,
    reads,
    statusRefreshes,
    switchWorktree,
    toastText,
  }
}

async function testRepositoryDefault() {
  const { button, completeFastForward } = await renderUndoPanel()
  await waitUntil(() => Boolean(button("View")))
  await act(async () => button("View")!.click())
  const picker = () => window.document.querySelector("select")!
  await waitUntil(() => picker()?.options.length === 2)
  assert.equal(picker().options[0]!.textContent, "Automatic (main)")
  await act(async () => {
    picker().value = staging
    picker().dispatchEvent(new window.Event("change", { bubbles: true }))
  })
  await waitUntil(() => !picker().disabled && defaultBranchOverride === staging)
  await act(async () => button("View")!.click())
  await waitUntil(() => button("Clean merged branches")?.textContent === "1")
  await completeFastForward()
  assert.equal((confirmedFastForward as { target: string }).target, staging)
}

async function testBranchCleanupSelection() {
  const { button } = await renderUndoPanel()
  const trigger = () => button("Clean merged branches")!
  const clean = () => button("Clean branches")!
  const checkbox = (label: string) =>
    [
      ...window.document.querySelectorAll<TestElement>(
        'label > [role="checkbox"]',
      ),
    ].find((element) => element.parentElement?.textContent.startsWith(label))!
  const local = () => checkbox("order-filters")
  const remote = () => checkbox("origin/order-filters")

  await waitUntil(() => trigger()?.textContent === "1")
  await act(async () => trigger().click())
  assert.equal(local().getAttribute("aria-checked"), "true")
  await act(async () => local().click())
  assert.equal(local().getAttribute("aria-checked"), "false")
  assert.ok(clean().disabled)
  assert.equal(trigger().textContent, "1")
  await act(async () => button("Cancel")!.click())
  await act(async () => trigger().click())
  assert.equal(local().getAttribute("aria-checked"), "true")

  await act(async () => local().click())
  await act(async () => checkbox("Also delete matching branches").click())
  await waitUntil(() => Boolean(remote()))
  assert.equal(local().getAttribute("aria-checked"), "false")
  assert.equal(remote().getAttribute("aria-checked"), "true")
  assert.equal(trigger().textContent, "2")
  assert.ok(!clean().disabled)
  await act(async () => clean().click())
  assert.deepEqual(confirmedCleanup, {
    repoPath,
    options: {
      deleteMergedPullRequestBranches: true,
      deleteMergedBranches: false,
      deleteSquashMergedBranches: false,
      includeRemoteBranches: true,
    },
    references: ["refs/remotes/origin/order-filters"],
  })
}

async function testUndoAfterWorktreeSwitch() {
  const {
    button,
    completeFastForward,
    reads,
    statusRefreshes,
    switchWorktree,
    toastText,
  } = await renderUndoPanel()
  await completeFastForward()
  await waitUntil(() => toastText().startsWith("Fast-forwarded 1 branch"))
  await act(async () => button("Undo")!.click())
  await waitUntil(() => undos.length === 1)

  await switchWorktree()

  await completeFastForward()
  await waitUntil(() => toastText().startsWith("Fast-forwarded 2 branches"))
  await act(async () => button("Undo")!.click())
  await waitUntil(() => undos.length === 2)
  assert.deepEqual(
    undos.map((undo) => undo.repoPath),
    [repoPath, worktree.path],
  )

  const readsBeforeUndo = reads(worktree.path)
  const statusBeforeUndo = statusRefreshes(worktree.path)
  await act(async () => undos[0]!.finish())
  await waitUntil(() => reads(worktree.path) === readsBeforeUndo + 1)
  await waitUntil(() => statusRefreshes(worktree.path) === statusBeforeUndo + 1)
  assert.ok(
    toastText().startsWith("Fast-forwarded 2 branches"),
    "an earlier undo leaves a later operation's toast",
  )

  await act(async () => undos[1]!.finish())
  await waitUntil(() => reads(worktree.path) === readsBeforeUndo + 2)
  await waitUntil(() => statusRefreshes(worktree.path) === statusBeforeUndo + 2)
  await waitUntil(() => !button("Undo"))
  assert.deepEqual(actions, [
    "fast_forward_merged_branches",
    "undo_ref_updates",
    "fast_forward_merged_branches",
    "undo_ref_updates",
  ])
}

async function testFirstUndoAfterWorktreeSwitch() {
  const {
    button,
    completeFastForward,
    reads,
    statusRefreshes,
    switchWorktree,
    toastText,
  } = await renderUndoPanel()
  await completeFastForward()
  await waitUntil(() => toastText().startsWith("Fast-forwarded 1 branch"))
  await switchWorktree()

  const originalReads = reads(repoPath)
  const readsBeforeUndo = reads(worktree.path)
  const statusBeforeUndo = statusRefreshes(worktree.path)
  await act(async () => button("Undo")!.click())
  await waitUntil(() => undos.length === 1)
  assert.deepEqual(
    undos.map(({ repoPath, updates }) => ({ repoPath, updates })),
    [{ repoPath, updates: fastForwardUpdates(1) }],
  )

  await act(async () => undos[0]!.finish())
  await waitUntil(() => reads(worktree.path) === readsBeforeUndo + 1)
  await waitUntil(() => statusRefreshes(worktree.path) === statusBeforeUndo + 1)
  await waitUntil(() => !button("Undo"))
  assert.equal(reads(repoPath), originalReads)
  assert.deepEqual(actions, [
    "fast_forward_merged_branches",
    "undo_ref_updates",
  ])
}

async function testComparePicker() {
  const {
    ContextMenu,
    ContextMenuContent,
    ContextMenuSub,
    ContextMenuSubContent,
    ContextMenuSubTrigger,
    ContextMenuTrigger,
  } = await import("@workspace/shadcn/components/context-menu")
  const { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } =
    await import("@workspace/shadcn/components/dropdown-menu")
  const { contextMenuComponents, dropdownMenuComponents } =
    await import("../menu-sections")
  const { RefPicker } = await import("../ref-picker")

  const action = (name: string) => () => actions.push(name)
  const candidates: PickerCandidate[] = [
    {
      disabled: "Unavailable",
      key: "disabled",
      kind: "branch",
      name: "disabled",
      onSelect: action("disabled"),
    },
    { key: "main", kind: "branch", name: "main", onSelect: action("main") },
    {
      key: "release",
      kind: "branch",
      name: "release",
      onSelect: action("release"),
    },
  ]
  const search = () =>
    window.document.querySelector<typeof window.HTMLInputElement.prototype>(
      "input[aria-label=Search]",
    )
  const press = (key: string) =>
    new window.KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key,
    })

  await act(async () =>
    root.render(
      <ContextMenu>
        <ContextMenuTrigger id="context-trigger">
          Context trigger
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuSub>
            <ContextMenuSubTrigger id="compare-trigger">
              Compare with
            </ContextMenuSubTrigger>
            <ContextMenuSubContent>
              <RefPicker
                candidates={candidates}
                components={contextMenuComponents}
                loading={false}
              />
            </ContextMenuSubContent>
          </ContextMenuSub>
        </ContextMenuContent>
      </ContextMenu>,
    ),
  )
  await act(async () =>
    window.document.getElementById("context-trigger")!.dispatchEvent(
      new window.MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
      }),
    ),
  )
  await act(async () =>
    window.document
      .getElementById("compare-trigger")!
      .dispatchEvent(press("ArrowRight")),
  )
  await waitUntil(() => Boolean(search()))
  const field = search()!
  const content = field.closest('[role="menu"]') as TestElement
  await act(async () => field.dispatchEvent(press("ArrowDown")))
  const item = window.document.activeElement!
  assert.equal(item.getAttribute("role"), "menuitem")
  await act(async () => item.dispatchEvent(press("r")))
  assert.equal(field.value, "r")
  assert.equal(window.document.activeElement, field)
  await act(async () => {
    content.focus()
    content.dispatchEvent(press("Backspace"))
  })
  assert.equal(field.value, "")
  assert.equal(window.document.activeElement, field)
  await act(async () => field.dispatchEvent(press("ArrowDown")))
  await act(async () =>
    window.document.activeElement!.dispatchEvent(press(" ")),
  )
  await waitUntil(() => !window.document.querySelector('[role="menu"]'))
  assert.deepEqual(actions, ["main"])

  await act(async () =>
    root.render(
      <DropdownMenu>
        <DropdownMenuTrigger data-testid="sheet-trigger">
          Sheet dropdown trigger
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <RefPicker
            candidates={candidates}
            components={dropdownMenuComponents}
            loading={false}
          />
        </DropdownMenuContent>
      </DropdownMenu>,
    ),
  )
  await act(async () =>
    window.document
      .querySelector('[data-testid="sheet-trigger"]')!
      .dispatchEvent(press("Enter")),
  )
  await waitUntil(() => Boolean(search()))
  await act(async () => search()!.dispatchEvent(press("Enter")))
  await waitUntil(() => !window.document.querySelector('[role="menu"]'))
  assert.deepEqual(actions, ["main", "main"])
}

async function testFailedBranchLookup() {
  const { OperationDialog } = await import("../commit-operation-menu")
  const commit = {
    activeLanes: [],
    authorGithubId: null,
    author: "Ada",
    date: "2026-01-01T00:00:00Z",
    hash: "commit-1",
    incomingLanes: [],
    lane: 0,
    laneCount: 1,
    parentLanes: [],
    parents: ["commit-2"],
    refs: [],
    subject: "Subject 1",
  }
  let closed = false

  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <OperationDialog
          onClose={() => {
            closed = true
          }}
          onCompleted={() => {}}
          repoPath={repoPath}
          request={{
            id: "resetBranch",
            into: { branch: "release", worktreePath: "/code/release" },
            repository: {
              currentBranch: "main",
              defaultBranch: "refs/heads/main",
              defaultBranchOverride: null,
              headSha: "commit-0",
              isDetached: false,
              isDirty: false,
              pendingOperation: null,
              remote: null,
              remotes: [],
            },
            source: null,
            target: {
              base: null,
              branches: [],
              commits: [commit],
              kind: "commits",
              tip: commit,
            },
          }}
        />
      </QueryClientProvider>,
    ),
  )
  await waitUntil(() => closed)
}

function captureIntervals() {
  const intervals = new Map<number, () => void>()
  spyOn(window, "setInterval").mockImplementation((callback, delay) => {
    intervals.set(delay!, () => callback())
    return setTimeout(noop)
  })
  return intervals
}

function captureRepositoryCheck(interval = 1_500) {
  const setTimeout = window.setTimeout.bind(window)
  let pending: { delay: number; run: () => void } | null = null
  spyOn(window, "setTimeout").mockImplementation((callback, delay) => {
    if (delay !== interval && delay !== interval * 6)
      return setTimeout(callback, delay)
    pending = { delay, run: () => callback() }
    return setTimeout(noop)
  })
  return {
    delay: () => pending?.delay ?? null,
    elapse: () => {
      const elapsed = pending
      pending = null
      elapsed?.run()
    },
  }
}

function HiddenTab({
  api,
  check,
}: {
  api: unknown
  check: () => Promise<void>
}) {
  useRepositoryCheck({
    check,
    interval: 2_000,
    isRelevant: () => true,
    panel: api as DockviewPanelApi,
  })
  return null
}

async function testWatchWithoutGraph() {
  const diffOnly = mode === "watch-diff-only"
  const { WORKTREE_REF } = await import("@workspace/ipc/constants")
  Object.assign(globalThis, {
    Document: window.Document,
    customElements: window.customElements,
    MouseEvent: window.MouseEvent,
    ShadowRoot: window.ShadowRoot,
    SVGElement: window.SVGElement,
    TouchEvent: window.TouchEvent,
  })
  mockWindows("main")
  const preferences = await import("../../../lib/last-used-preferences")
  spyOn(preferences, "useLastUsedPreferences").mockReturnValue([
    { diff: {}, graph: {}, workingTree: {} },
    noop,
  ])
  spyOn(
    await import("../../../components/theme-provider"),
    "useTheme",
  ).mockReturnValue("light")
  spyOn(
    await import("../../diff/diff-file-row"),
    "DiffWorkerPool",
  ).mockReturnValue(<></>)
  spyOn(window.document, "hasFocus").mockReturnValue(true)
  const intervals = captureIntervals()
  const check = captureRepositoryCheck(2_000)
  let offline = false
  let reads = 0
  const checks = spyOn(
    await import("../use-repository-check"),
    "useRepositoryCheck",
  )
  const tree = spyOn(
    await import("../../working-tree/working-tree-panel"),
    "WorkingTreePanel",
  )
  const { RepositoryView } = await import("../../repository/repository-view")
  const { REPOSITORY_LAYOUT_VERSION } =
    await import("../../../lib/repository-layout")
  const panel = (id: string, component: string) => ({
    id,
    contentComponent: component,
    tabComponent: component,
    params: {
      name: "app",
      path: component === "graph" ? worktree.path : repoPath,
      ...(component === "diff" ?
        { baseRef: "HEAD", headRef: WORKTREE_REF }
      : {}),
    },
    title: component,
  })
  const panels =
    diffOnly ?
      { tree: panel("tree", "diff") }
    : {
        tree: panel("tree", "working-tree"),
        diff: panel("diff", "diff"),
        a: panel("a", "graph"),
        b: panel("b", "graph"),
      }
  const watches: CommandArgs<"watch_repository">[] = []
  let home = "/code/home"
  const unwatch = Promise.withResolvers<void>()
  const unwatched: string[] = []
  const refresh = jest.fn()
  mockIPC(
    (command, args) => {
      if (command === "project_layout")
        return {
          path: home,
          layout: {
            version: REPOSITORY_LAYOUT_VERSION,
            layout: {
              grid: {
                root: {
                  type: "branch",
                  data: [
                    {
                      type: "leaf",
                      data: {
                        id: "1",
                        views: Object.keys(panels),
                        activeView: "tree",
                      },
                      size: 900,
                    },
                  ],
                  size: 700,
                },
                height: 700,
                width: 900,
                orientation: "HORIZONTAL",
              },
              panels,
            },
          },
        }
      if (command === "project_by_id") {
        if (offline) throw new Error("offline")
        assert.deepEqual(args, { project: repoPath })
        return { path: home }
      }
      if (command === "unwatch_repository") {
        unwatched.push((args as { clientId: string }).clientId)
        return unwatch.promise
      }
      if (command === "watch_repository") {
        if (offline) throw new Error("offline")
        const watch = args as (typeof watches)[number]
        watches.push(watch)
        if (watch.repoPath !== home) throw new Error("missing worktree")
        return { projectId: repoPath, isWatchingFiles: true }
      }
      if (command === "compare_refs")
        return { baseSha: "base", headSha: WORKTREE_REF, files: [] }
      if (command === "working_tree_fingerprint") {
        reads++
        return "fingerprint"
      }
      if (command === "working_tree")
        return {
          branch: null,
          headSha: null,
          headMessage: null,
          indexFingerprint: "index",
          pendingOperation: null,
          conflicted: [],
          staged: [],
          unstaged: [],
        }
      if (command === "refresh_repository") refresh()
      if (command === "settings") return new Promise(noop)
    },
    { shouldMockEvents: true },
  )
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <RepositoryView
          onCloseRepository={noop}
          onOpenedRepositoryShown={noop}
          openedRepository={null}
          project={repoPath}
          registerLayoutFlush={() => noop}
        />
      </QueryClientProvider>,
    ),
  )
  await waitUntil(() => reads > 0)
  if (!diffOnly) {
    const api = tree.mock.calls[0][0].containerApi
    const fileRenders = () =>
      checks.mock.calls.flatMap(([{ panel }]) => (panel ? [panel.id] : []))
    const renders = fileRenders()
    assert.deepEqual(new Set(renders), new Set(["tree", "diff"]))
    await act(async () => intervals.get(20_000)!())
    assert.deepEqual(
      fileRenders(),
      renders,
      "renewing the graph watch leaves file tabs alone",
    )
    await act(async () => api.getPanel("diff")!.api.setActive())
    const beforeReturn = reads
    await act(async () => api.getPanel("tree")!.api.setActive())
    assert.equal(
      reads,
      beforeReturn + 1,
      "returning to the tree checks for missed edits",
    )
    await act(async () => api.getPanel("diff")!.api.close())
    await act(async () => api.getPanel("a")!.api.close())
    await act(async () =>
      api.getPanel("b")!.api.updateParameters({ path: "/code/other" }),
    )
    assert.equal(watches.length, 2, "changing a tab path keeps the watch")
    await act(async () => api.getPanel("b")!.api.close())
  }
  assert.deepEqual(new Set(watches.map((w) => w.repoPath)), new Set([home]))
  assert.deepEqual(unwatched, [])
  const initial = reads
  await act(async () => check.elapse())
  assert.equal(reads, initial, "a quiet tab stops polling")
  await act(async () =>
    emit("repository-changed", {
      projectId: repoPath,
      isShared: false,
      worktreePaths: [repoPath],
    }),
  )
  assert.equal(reads, initial + 1)
  assert.deepEqual(
    watches.map((w) => w.isVisible),
    diffOnly ? [false] : [true, true, false],
  )
  await act(async () => {
    window.dispatchEvent(new window.Event("focus"))
    await Bun.sleep(200)
  })
  assert.equal(reads, initial + 2, "focus checks for missed edits")
  assert.equal(refresh.mock.calls.length, 0)
  offline = true
  await act(async () => intervals.get(20_000)!())
  await act(async () => check.elapse())
  assert.equal(reads, initial + 3, "a failed renewal restores the timer")
  offline = false
  if (diffOnly) {
    await act(async () => emit("close-tab"))
    await act(async () => emit("reopen-tab"))
    assert.deepEqual(unwatched, [watches[0].clientId])
    assert.equal(watches.length, 1, "reopening waits for unregister")
    home = "/code/remaining"
    await act(async () => unwatch.resolve())
    await act(async () => intervals.get(20_000)!())
    const renewed = { ...watches[0], repoPath: home }
    assert.deepEqual(watches, [watches[0], watches[0], renewed, renewed])
    return
  }
  await act(async () => emit("reopen-tab"))
  assert.equal(watches.length, 4)
  assert.equal(watches.at(-1)?.isVisible, true)
  assert.equal(watches.at(-1)?.repoPath, home)
  assert.equal(new Set(watches.map((w) => w.clientId)).size, 1)
}

async function testWatchLifetime() {
  const { useRepositorySync, useWatchedProject } =
    await import("../use-repository-sync")
  const intervals = captureIntervals()
  const refresh = Promise.withResolvers<void>()
  let offline = false
  mockIPC(
    async (command, args) => {
      if (command === "unwatch_repository") return
      if (command === "refresh_repository") await refresh.promise
      if (command === "watch_repository" && offline) throw new Error("offline")
      return {
        projectId: (args as { repoPath: string }).repoPath,
        isWatchingFiles: true,
      }
    },
    { shouldMockEvents: true },
  )

  function Tab({ path }: { path: string }) {
    const sync = useRepositorySync(path)
    return (
      <button onClick={() => void sync.refresh("manual")}>
        {useWatchedProject()}
      </button>
    )
  }
  const render = (path: string, second = false) =>
    act(async () =>
      root.render(
        <GraphWindow key={path} path={path}>
          <Tab path={path} />
          {second && <Tab path={path} />}
        </GraphWindow>,
      ),
    )
  await render(repoPath, true)
  await render(repoPath)
  assert.equal(container.textContent, repoPath, "one tab still watches")
  await act(async () => container.querySelector("button")!.click())
  await render("/next")
  await act(async () => refresh.resolve())
  assert.equal(container.textContent, "/next", "late refresh from the old tab")

  offline = true
  await act(async () => intervals.get(20_000)!())
  assert.equal(container.textContent, "", "a failed renewal restores polling")
  offline = false
  await act(async () => intervals.get(20_000)!())
  assert.equal(container.textContent, "/next")
}

async function testWatchRenewal() {
  const { useWatchedProject } = await import("../use-repository-sync")
  const intervals = captureIntervals()
  const slow = Promise.withResolvers<void>()
  const late = Promise.withResolvers<void>()
  const registered = new Set<string>()
  let calls = 0
  mockIPC(
    async (command, args) => {
      const { clientId } = args as { clientId: string }
      if (command === "unwatch_repository") return registered.delete(clientId)
      if (command !== "watch_repository") return
      const call = ++calls
      if (call === 2) await slow.promise
      if (call === 4) await late.promise
      registered.add(clientId)
      return { projectId: repoPath, isWatchingFiles: call !== 2 }
    },
    { shouldMockEvents: true },
  )
  function Tab() {
    return useWatchedProject()
  }
  await act(async () =>
    root.render(
      <GraphWindow>
        <Tab />
      </GraphWindow>,
    ),
  )
  const renew = () => act(async () => intervals.get(20_000)!())
  await renew()
  await renew()
  assert.equal(calls, 3, "a hung renewal does not block the next interval")
  await act(async () => slow.resolve())
  assert.equal(container.textContent, repoPath, "the newer result wins")
  await renew()
  await act(async () => root.render(null))
  assert.equal(registered.size, 0, "closing unregisters immediately")
  await act(async () => late.resolve())
  assert.equal(registered.size, 0, "a late watch is unregistered")
}

async function testWatchedFiles() {
  const intervals = captureIntervals()
  const hasFocus = spyOn(window.document, "hasFocus").mockReturnValue(true)
  const other = "/code/feature"
  const repositoryCheck = captureRepositoryCheck()
  const tabCheck = Promise.withResolvers<void>()
  const checkTab = jest.fn(() => tabCheck.promise)
  let showTab: (event: { isVisible: boolean }) => void = noop
  const tab = {
    isVisible: false,
    onDidVisibilityChange: (listener: typeof showTab) => {
      showTab = listener
      return { dispose() {} }
    },
  }
  await act(async () =>
    root.render(
      <GraphWindow>
        <Harness />
        <HiddenTab api={tab} check={checkTab} />
      </GraphWindow>,
    ),
  )
  const reads = async (action: () => unknown) => {
    statusPaths.length = 0
    await act(async () => {
      await action()
      await Bun.sleep(5)
    })
    return [...statusPaths]
  }
  const change = (
    worktreePaths: string[],
    isShared = false,
    projectId = repoPath,
  ) =>
    reads(() =>
      emit("repository-changed", { projectId, worktreePaths, isShared }),
    )
  const tick = (count: number) =>
    reads(async () => {
      for (let index = 0; index < count; index++) {
        intervals.get(10_000)!()
        await Bun.sleep(0)
      }
    })
  assert.deepEqual(statusPaths, [undefined])
  assert.deepEqual(
    await reads(() => status.resolve([])),
    [undefined],
    "the first watched read starts after the pending poll",
  )

  const { getWorktreeStatusCache } = await import("../worktree-status-cache")
  await tick(59)
  await change([repoPath])
  status = Promise.withResolvers<unknown[]>()
  void getWorktreeStatusCache(repoPath).refresh()
  assert.deepEqual(await change([repoPath]), [])
  await tick(1)
  assert.deepEqual(
    await reads(() => status.resolve([])),
    [undefined],
    "the periodic read covers changes reported during an earlier full read",
  )

  assert.deepEqual(await tick(5), [], "quiet worktrees are not read")
  assert.deepEqual(await change([other], false, "/another"), [])
  assert.deepEqual(await change([other]), [[other]])
  assert.deepEqual(await change([], true), [[repoPath]])
  assert.deepEqual(await change([other, repoPath]), [], "reads are spaced out")
  assert.deepEqual(await tick(1), [[other, repoPath]])
  assert.deepEqual(await change([other, repoPath]), [])
  assert.deepEqual(await tick(5), [[repoPath]])
  assert.deepEqual(await tick(1), [[other]])

  await tick(6)
  status = Promise.withResolvers<unknown[]>()
  assert.deepEqual(await change([other]), [[other]])
  for (let index = 0; index < 3; index++) {
    await change([repoPath, other])
    await tick(6)
  }
  assert.deepEqual(await reads(() => status.resolve([])), [[repoPath, other]])

  hasFocus.mockReturnValue(false)
  await tick(6)
  assert.deepEqual(await change([repoPath]), [[repoPath]])
  assert.deepEqual(await change([repoPath]), [])
  assert.deepEqual(await tick(5), [])
  assert.deepEqual(await tick(1), [[repoPath]])

  hasFocus.mockReturnValue(true)
  assert.deepEqual(
    await reads(() => window.dispatchEvent(new window.Event("focus"))),
    [[repoPath]],
  )
  assert.deepEqual(
    await tick(60),
    [undefined],
    "every worktree is read at times",
  )

  const checks = async (action: () => unknown) => {
    const before = fingerprintReads.length
    await reads(action)
    return fingerprintReads.length - before
  }
  await checks(repositoryCheck.elapse)
  assert.equal(repositoryCheck.delay(), null, "a quiet repository has no timer")
  assert.equal(await checks(() => change([repoPath])), 0)
  assert.equal(await checks(() => change([], true)), 1)
  assert.equal(await checks(() => change([], true)), 0, "checks are spaced out")
  assert.equal(await checks(repositoryCheck.elapse), 1)
  await checks(repositoryCheck.elapse)
  assert.equal(repositoryCheck.delay(), null)

  const pending = Promise.withResolvers<string>()
  fingerprint = pending.promise
  await change([], true)
  await checks(repositoryCheck.elapse)
  await reads(() => pending.reject(new Error("busy")))
  fingerprint = "unchanged"
  assert.equal(
    await checks(repositoryCheck.elapse),
    1,
    "a failed check retries",
  )
  assert.equal(await checks(repositoryCheck.elapse), 0)
  assert.equal(repositoryCheck.delay(), null)

  const graphs = graphReads.length
  fingerprint = "changed"
  await change([], true)
  assert.equal(graphReads.length, graphs + 1)

  assert.equal(checkTab.mock.calls.length, 0, "a hidden tab checks nothing")
  tab.isVisible = true
  await reads(() => showTab(tab))
  assert.equal(checkTab.mock.calls.length, 1)
  tab.isVisible = false
  showTab(tab)
  tab.isVisible = true
  showTab(tab)
  assert.equal(checkTab.mock.calls.length, 1, "checks do not overlap")
  await reads(() => tabCheck.resolve())
  assert.equal(
    checkTab.mock.calls.length,
    2,
    "returning to the tab queues a fresh check",
  )

  const inFlight = Promise.withResolvers<string>()
  fingerprint = inFlight.promise
  const focus = () => window.dispatchEvent(new window.Event("focus"))
  assert.equal(await checks(focus), 1)
  fingerprint = "edited while away"
  assert.equal(await checks(focus), 0)
  assert.equal(await checks(repositoryCheck.elapse), 0)
  await reads(() => inFlight.resolve("changed"))
  assert.equal(
    graphReads.length,
    graphs + 2,
    "returning catches the missed edit",
  )
  assert.equal(await checks(repositoryCheck.elapse), 0)
  assert.equal(repositoryCheck.delay(), null)
}

async function testUnfocusedPolling() {
  const intervals = captureIntervals()
  const repositoryCheck = captureRepositoryCheck()
  const hasFocus = spyOn(window.document, "hasFocus")
  const reads = async (log: string[], delay: number, ticks = 6) => {
    const before = log.length
    for (let tick = 0; tick < ticks; tick++)
      await act(async () => {
        intervals.get(delay)!()
        await Bun.sleep(0)
      })
    return log.length - before
  }
  status.resolve([])
  await act(async () =>
    root.render(
      <GraphWindow>
        <Harness />
      </GraphWindow>,
    ),
  )
  await waitForBadge("1")

  const checks = async (log: string[]) => {
    const before = log.length
    await act(async () => {
      repositoryCheck.elapse()
      await Bun.sleep(5)
    })
    return log.length - before
  }
  for (const [focused, expected, delay] of [
    [true, 6, 1_500],
    [false, 1, 9_000],
  ] as const) {
    hasFocus.mockReturnValue(focused)
    assert.equal(await checks(fingerprintReads), 1)
    assert.equal(repositoryCheck.delay(), delay)
    assert.equal(await reads(statusReads, 10_000), expected)
  }

  fingerprint = "changed"
  assert.equal(await checks(graphReads), 1)
  assert.equal(await checks(graphReads), 0)

  await act(async () => container.querySelectorAll("button")[2].click())
  fingerprint = "changed again"
  assert.equal(await checks(graphReads), 1, "a change right after a refresh")

  const syncs = cleanupReads
  await act(async () => intervals.get(20_000)!())
  assert.equal(cleanupReads, syncs, "a sync that found nothing new")
  pullRequestsVersion = "1"
  await act(async () => intervals.get(20_000)!())
  assert.equal(cleanupReads, syncs + 1)
}

try {
  if (mode === "unfocused-polling") await testUnfocusedPolling()
  else if (mode === "watch-without-graph" || mode === "watch-diff-only")
    await testWatchWithoutGraph()
  else if (mode === "watch-lifetime") await testWatchLifetime()
  else if (mode === "watch-renewal") await testWatchRenewal()
  else if (mode === "watched-files") await testWatchedFiles()
  else if (mode === "compare-picker") await testComparePicker()
  else if (mode === "failed-branch-lookup") await testFailedBranchLookup()
  else if (choosingDefault) await testRepositoryDefault()
  else if (testingCleanup) await testBranchCleanupSelection()
  else if (testingPreview) await testFastForwardPreview()
  else if (undoingLate) await testFirstUndoAfterWorktreeSwitch()
  else if (undoing) await testUndoAfterWorktreeSwitch()
  else if (testingRefresh || testingStash || mode === "search-shortcut")
    await testRefresh()
  else if (browser) await testBrowserWindows()
  else if (choosingWorktree) await testWorktreeSelector()
  else await testBadges()
} finally {
  await act(async () => root.unmount())
  client.clear()
  await window.happyDOM.close()
}
