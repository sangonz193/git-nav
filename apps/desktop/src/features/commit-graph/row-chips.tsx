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
import { AppWindow, Archive, Cloud, CloudOff } from "lucide-react"

import { worktreeTooltip } from "../working-tree/working-tree-state"
import { chipBody, chipClassName, pullRequestIcon } from "./chip-body"
import {
  chipKey,
  chipLabel,
  pullRequestStatus,
  sameRef,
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
              {pullRequestStatus(pullRequest, ref)}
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
  const ref =
    chip.kind === "stash" || chip.kind === "worktree" ? null : chip.ref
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
                chipClassName(chip),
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
              {chipBody(chip)}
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
