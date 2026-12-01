import { type WorktreeTarget } from "@/lib/navigation"
import type { ReactNode } from "react"
import { cn } from "@workspace/shadcn/lib/utils"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@workspace/shadcn/components/context-menu"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/shadcn/components/tooltip"
import { AppWindow, Archive, Cloud, CloudOff, FilePen } from "lucide-react"

import { worktreeTooltip } from "../working-tree/working-tree-state"
import {
  chipKey,
  chipLabel,
  PULL_REQUEST_STATE_LABELS,
  refSyncLabel,
  sameRef,
  splitRefLabel,
  syncDescription,
  worktreeChanges,
  worktreeDescription,
  worktreeTooltipFacts,
  type Commit,
  type CommitSelection,
  type DisplayRef,
  type RowChip,
  type RowWorktree,
  type Selection,
  type StashEntry,
} from "./commit-graph"
import {
  CHIP_ICONS,
  type DialogRequest,
  type RepositoryState,
} from "./commit-operations"
import { pullRequestIcon } from "./menu-sections"
import { ChipMenuBody } from "./row-context-menu"

export type ChipMenuContext = {
  commitTarget: (sha: string) => CommitSelection | null
  copyText: (value: string) => void
  openCommitDiff: (commit: Commit) => void
  openPullRequest: (url: string) => void
  openRangeDiff: (selection: CommitSelection) => void
  openRefDiff: (ref: DisplayRef, baseRef?: string) => void
  openStashDiff: (entry: StashEntry) => void
  openWorkingTree: (worktree: RowWorktree) => void
  openWorktree: (path: string, target: WorktreeTarget) => void
  openWorktreeGraph: (worktree: RowWorktree) => void
  openWorktreeDiff: (worktree: RowWorktree, baseRef?: string) => void
  repoPath: string
  repository: RepositoryState | null
  selectCommit: (commit: Commit) => void
  selectRef: (ref: DisplayRef, sha: string) => void
  selectedRef: { ref: DisplayRef; sha: string } | null
  selection: Selection | null
  setRequest: (request: DialogRequest) => void
  stackParent: (branch: string, sha: string) => string | null
  worktrees: RowWorktree[]
}

function worktreeMarker(worktree: RowWorktree) {
  const changes = worktreeChanges(worktree)
  const classes = [
    "commit-ref-worktree",
    worktree.pendingOperation && "commit-ref-worktree-pending",
  ]
    .filter(Boolean)
    .join(" ")
  return (
    <span className={classes} key={worktree.path}>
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

function chipAriaLabel(chip: RowChip) {
  if (chip.kind === "stash") {
    return `Show the changes in ${chip.entry.name}`
  }
  if (chip.kind === "worktree") {
    const changes = worktreeChanges(chip.worktree)
    return changes > 0 ?
        `Show ${changes} uncommitted change${changes === 1 ? "" : "s"} in ${chipLabel(chip)}`
      : `The ${chipLabel(chip)} worktree`
  }
  return (
    chip.ref.checkedOut ? "Currently checked out"
    : chip.ref.worktrees.length > 0 ?
      `Checked out in the ${chip.ref.worktrees[0].name} worktree`
    : undefined
  )
}

function tooltipFact(icon: ReactNode, children: ReactNode, key?: string) {
  return (
    <div
      className="flex items-start gap-1.5 text-muted-foreground [&_svg]:mt-0.5 [&_svg]:size-3 [&_svg]:shrink-0"
      key={key}
    >
      {icon}
      <span className="flex min-w-0 flex-col">{children}</span>
    </div>
  )
}

function worktreeFact(worktree: RowWorktree) {
  const [status, ...details] = worktreeDescription(worktree).split("\n")
  return tooltipFact(
    <AppWindow />,
    <>
      <span>{status}</span>
      {details.length > 0 && <span>{details.join(" · ")}</span>}
    </>,
    worktree.path,
  )
}

function chipTooltip(chip: RowChip) {
  if (chip.kind === "stash") {
    return (
      <div className="flex flex-col gap-1">
        <div className="font-medium break-words">
          {chip.entry.message || chip.entry.name}
        </div>
        {tooltipFact(
          <Archive />,
          [chip.entry.name, chip.entry.branch && `on ${chip.entry.branch}`]
            .filter(Boolean)
            .join(" · "),
        )}
      </div>
    )
  }
  if (chip.kind === "worktree") {
    const { worktree } = chip
    const facts = worktreeTooltipFacts(worktree)
    return (
      <div className="flex flex-col gap-1">
        <div className="font-medium break-words">
          {worktreeTooltip(worktree)}
        </div>
        {facts.length > 0 &&
          tooltipFact(<AppWindow />, <span>{facts.join(" · ")}</span>)}
      </div>
    )
  }
  const { ref } = chip
  const sync = syncDescription(ref)
  return (
    <div className="flex flex-col gap-1">
      <div className="font-medium break-words">{ref.label}</div>
      {sync &&
        tooltipFact(
          ref.sync?.upstream && !ref.sync.isGone ? <Cloud /> : <CloudOff />,
          sync,
        )}
      {ref.pullRequests.map((pullRequest) =>
        tooltipFact(
          pullRequestIcon(pullRequest.state),
          <>
            <span className="text-popover-foreground">
              {`${ref.pullRequests.length > 1 ? pullRequest.repository : ""}#${pullRequest.number} ${PULL_REQUEST_STATE_LABELS[pullRequest.state]}`}
            </span>
            <span className="line-clamp-2">{pullRequest.title}</span>
          </>,
          pullRequest.url,
        ),
      )}
      {ref.worktrees.map(worktreeFact)}
    </div>
  )
}

const OVERFLOW_TOOLTIP_LIMIT = 8

// A crowded row can fold away dozens of refs, so the tooltip names the first few and leaves the rest to the
// menu the chip opens.
export function overflowTooltip(chips: RowChip[]) {
  const listed =
    chips.length <= OVERFLOW_TOOLTIP_LIMIT + 1 ?
      chips
    : chips.slice(0, OVERFLOW_TOOLTIP_LIMIT)
  return (
    <div className="flex flex-col gap-1">
      {listed.map((chip, index) => {
        const Icon = CHIP_ICONS[chip.kind]
        return tooltipFact(
          <Icon />,
          <span className="break-words text-popover-foreground">
            {chipLabel(chip)}
          </span>,
          `${chipLabel(chip)}-${index}`,
        )
      })}
      {chips.length > listed.length && (
        <div className="text-muted-foreground">
          {`and ${chips.length - listed.length} more`}
        </div>
      )}
    </div>
  )
}

export function rowChip(menus: ChipMenuContext, chip: RowChip, sha: string) {
  const Icon = CHIP_ICONS[chip.kind]
  const ref =
    chip.kind === "stash" || chip.kind === "worktree" ? null : chip.ref
  // A ref name is distinguished by its tail, so the middle of it goes first. A stash message and a worktree
  // name read the other way round and keep their opening characters instead.
  const { start, end } =
    ref ? splitRefLabel(ref.label) : { start: chipLabel(chip), end: "" }
  const sync = ref && refSyncLabel(ref)
  const pullRequests = ref?.pullRequests ?? []
  // A worktree holding no branch is a chip of its own; one holding a branch is a marker inside that chip.
  const chipWorktrees =
    chip.kind === "worktree" ? [chip.worktree] : (ref?.worktrees ?? [])
  const selected =
    ref !== null &&
    menus.selectedRef !== null &&
    sameRef(menus.selectedRef.ref, ref) &&
    menus.selectedRef.sha === sha
  // Neither a stash nor a worktree has a place in a selection, so their chips go straight to their changes.
  const activate = () => {
    if (chip.kind === "stash") {
      return menus.openStashDiff(chip.entry)
    }
    if (chip.kind === "worktree") {
      return worktreeChanges(chip.worktree) > 0 ?
          menus.openWorktreeDiff(chip.worktree)
        : undefined
    }
    return menus.selectRef(chip.ref, sha)
  }
  return (
    <ContextMenu key={chipKey(chip)}>
      <Tooltip>
        {/* Radix context menu triggers do not stop propagation, so the row menu would open on top of this one. */}
        <ContextMenuTrigger
          asChild
          onContextMenu={(event) => event.stopPropagation()}
        >
          <TooltipTrigger asChild>
            <button
              aria-label={chipAriaLabel(chip)}
              aria-pressed={ref === null ? undefined : selected}
              className={cn(
                "commit-ref",
                `commit-ref-${chip.kind}`,
                ref?.checkedOut && "commit-ref-current",
                chip.kind === "worktree" &&
                  !chip.worktree.branch &&
                  "commit-ref-detached",
                selected && "commit-ref-selected",
              )}
              // Keyboard activation arrives as a click with no pointer behind it.
              onClick={(event) => event.detail === 0 && activate()}
              onPointerDown={(event) => {
                event.stopPropagation()
                // Acting on click would also answer the stray click a context menu leaves behind when it closes over this chip.
                if (event.button === 0) {
                  activate()
                }
              }}
              type="button"
            >
              {ref?.checkedOut && <span className="commit-ref-head">HEAD</span>}
              {chipWorktrees.map(worktreeMarker)}
              <Icon />
              <span className="commit-ref-label">
                <span className="commit-ref-label-start">{start}</span>
                {end && <span className="commit-ref-label-end">{end}</span>}
              </span>
              {pullRequests.map((pullRequest) => (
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
                    ref?.sync?.isGone && "commit-ref-sync-gone",
                  )}
                >
                  {sync}
                </span>
              )}
            </button>
          </TooltipTrigger>
        </ContextMenuTrigger>
        <TooltipContent>{chipTooltip(chip)}</TooltipContent>
      </Tooltip>
      <ContextMenuContent>
        <ChipMenuBody chip={chip} menus={menus} sha={sha} />
      </ContextMenuContent>
    </ContextMenu>
  )
}
