import { cn } from "@workspace/shadcn/lib/utils"
import {
  AppWindow,
  FilePen,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
} from "lucide-react"

import {
  chipLabel,
  refSyncLabel,
  splitRefLabel,
  worktreeChanges,
  type PullRequestState,
  type RowChip,
  type RowWorktree,
} from "./commit-graph"
import { CHIP_ICONS } from "./commit-operations"

const PULL_REQUEST_ICONS = {
  open: GitPullRequest,
  draft: GitPullRequestDraft,
  merged: GitMerge,
  closed: GitPullRequestClosed,
}

export function pullRequestIcon(state: PullRequestState) {
  const Icon = PULL_REQUEST_ICONS[state]
  return <Icon />
}

function worktreeMarker(worktree: RowWorktree) {
  const changes = worktreeChanges(worktree)
  return (
    <span
      className={cn(
        "commit-ref-worktree",
        worktree.pendingOperation && "commit-ref-worktree-pending",
      )}
      key={worktree.path}
    >
      <span className="commit-ref-worktree-icon">
        <AppWindow />
      </span>
      {changes > 0 && (
        <span className="commit-ref-worktree-changes">
          <FilePen />
          <span className="commit-ref-worktree-count">{changes}</span>
        </span>
      )}
    </span>
  )
}

export function chipClassName(chip: RowChip) {
  return cn(
    "commit-ref",
    `commit-ref-${chip.kind}`,
    chip.kind !== "stash" &&
      chip.kind !== "worktree" &&
      chip.ref.checkedOut &&
      "commit-ref-current",
    chip.kind === "worktree" && !chip.worktree.branch && "commit-ref-detached",
  )
}

export function chipBody(chip: RowChip, { inMenu = false } = {}) {
  const Icon = CHIP_ICONS[chip.kind]
  const ref =
    chip.kind === "stash" || chip.kind === "worktree" ? null : chip.ref
  // A ref name is distinguished by its tail, so the middle of it goes first. A stash message and a worktree
  // name read the other way round and keep their opening characters instead.
  const { start, end } =
    ref ? splitRefLabel(ref.label) : { start: chipLabel(chip), end: "" }
  const sync = ref && refSyncLabel(ref)
  // A worktree holding no branch is a chip of its own; one holding a branch is a marker inside that chip.
  const worktrees =
    chip.kind === "worktree" ? [chip.worktree] : (ref?.worktrees ?? [])
  return (
    <>
      {ref?.checkedOut && <span className="commit-ref-head">HEAD</span>}
      {worktrees.map(worktreeMarker)}
      <Icon />
      <span className="commit-ref-label">
        <span className="commit-ref-label-start">{start}</span>
        {end && <span className="commit-ref-label-end">{end}</span>}
      </span>
      {ref?.pullRequests.map((pullRequest) => (
        <span
          className={`commit-ref-pull-request commit-ref-pull-request-${pullRequest.state}`}
          key={pullRequest.url}
        >
          {pullRequestIcon(pullRequest.state)}
          {`#${pullRequest.number}`}
        </span>
      ))}
      {sync && (
        <span
          className={cn(
            "commit-ref-sync",
            ref.sync?.isGone && "commit-ref-sync-gone",
          )}
        >
          {sync}
        </span>
      )}
      {inMenu && chip.kind === "stash" && (
        <>
          {chip.entry.message && (
            <span className="commit-ref-stash-source">{chip.entry.name}</span>
          )}
          {chip.entry.branch && (
            <span className="commit-ref-stash-source commit-ref-stash-branch">
              {`· ${chip.entry.branch}`}
            </span>
          )}
        </>
      )}
    </>
  )
}
