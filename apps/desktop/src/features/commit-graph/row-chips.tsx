import type { StashEntry } from "@/lib/generated/StashEntry"
import type { RepositoryState } from "@/lib/generated/RepositoryState"
import { type WorktreeTarget } from "@/lib/navigation"
import type { ReactNode } from "react"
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

import {
  worktreeBranch,
  worktreeName,
} from "../working-tree/working-tree-state"
import { chipBody, chipClassName, pullRequestIcon } from "./chip-body"
import { ChipButton } from "./chip-button"
import {
  chipAriaLabel,
  chipKey,
  chipLabel,
  chipStatus,
  otherWorktree,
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
} from "./commit-graph"
import { CHIP_ICONS, type DialogRequest } from "./commit-operations"
import { consumeLongPress, startLongPress } from "./long-press"
import { chipMenuSections, listMenuComponents } from "./menu-sections"
import { ChipMenuBody } from "./row-context-menu"
import { CONTEXT_MENU_MIN_WIDTH } from "@/lib/menu-width"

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
  // Set on a phone, where a ref's menu opens as a bottom sheet rather than beside the pointer.
  showMenuSheet: ((root: ReactNode) => void) | null
  stackParent: (branch: string, sha: string) => string | null
  worktrees: RowWorktree[]
}

function tooltipFact(icon: ReactNode, children: ReactNode, key?: string) {
  return (
    <div
      className="flex items-start gap-1.5 [&_svg]:mt-0.5 [&_svg]:size-3 [&_svg]:shrink-0"
      key={key}
    >
      {icon}
      <span className="flex min-w-0 flex-col">{children}</span>
    </div>
  )
}

function worktreeFact(worktree: RowWorktree, ref: DisplayRef) {
  const [status, ...details] = worktreeDescription(worktree).split("\n")
  return tooltipFact(
    <AppWindow />,
    <>
      <span
        className="opacity-80"
        aria-hidden={worktree === otherWorktree(ref)}
      >
        {status}
      </span>
      {details.length > 0 && (
        <span className="opacity-80">
          {ref.worktrees.length > 1 && (
            <span className="sr-only">{`${worktree.name}: `}</span>
          )}
          {details.join(" · ")}
        </span>
      )}
    </>,
    worktree.path,
  )
}

// A focused chip is described by its tooltip, which hides what the chip's name already says and spells out its other badges.
function chipTooltip(chip: RowChip) {
  if (chip.kind === "stash") {
    const { entry } = chip
    return (
      <div className="flex flex-col gap-1">
        <div aria-hidden className="font-medium break-words">
          {entry.message || entry.name}
        </div>
        {tooltipFact(
          <Archive />,
          <span className="opacity-80">
            <span aria-hidden>
              {entry.name}
              {entry.branch && " · "}
            </span>
            {entry.branch && `on ${entry.branch}`}
          </span>,
        )}
      </div>
    )
  }
  if (chip.kind === "worktree") {
    const { worktree } = chip
    const facts = worktreeTooltipFacts(worktree)
    const folder = worktreeName(worktree.path)
    const branch = worktreeBranch(worktree)
    return (
      <div className="flex flex-col gap-1">
        <div className="font-medium break-words">
          <span aria-hidden={folder === chipLabel(chip)}>{folder}</span>
          {branch && <span aria-hidden>{` · ${branch}`}</span>}
        </div>
        {facts.length > 0 &&
          tooltipFact(
            <AppWindow />,
            <span className="opacity-80">{facts.join(" · ")}</span>,
          )}
      </div>
    )
  }
  const { ref } = chip
  const sync = syncDescription(ref)
  return (
    <div className="flex flex-col gap-1">
      <div aria-hidden className="font-medium break-words">
        {ref.label}
      </div>
      {sync &&
        tooltipFact(
          ref.sync?.upstream && !ref.sync.isGone ? <Cloud /> : <CloudOff />,
          <span className="opacity-80">{sync}</span>,
        )}
      {ref.pullRequests.map((pullRequest) =>
        tooltipFact(
          pullRequestIcon(pullRequest.state),
          <>
            <span>
              <span className="sr-only">Pull request </span>
              {pullRequestStatus(pullRequest, ref)}
            </span>
            <span className="line-clamp-2 opacity-80">{pullRequest.title}</span>
          </>,
          pullRequest.url,
        ),
      )}
      {ref.worktrees.map((worktree) => worktreeFact(worktree, ref))}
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
          <span className="break-words">{chipLabel(chip)}</span>,
          `${chipLabel(chip)}-${index}`,
        )
      })}
      {chips.length > listed.length && (
        <div className="opacity-80">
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
  const showMenuSheet = menus.showMenuSheet
  if (showMenuSheet) {
    const showMenu = () =>
      showMenuSheet(
        chipMenuSections(menus, chip, sha, listMenuComponents, true),
      )
    return (
      <Tooltip key={chipKey(chip)}>
        <TooltipTrigger asChild>
          <ChipButton
            aria-label={chipAriaLabel(chip)}
            aria-pressed={ref === null ? undefined : selected}
            className={chipClassName(chip, { selected })}
            onClick={(event) => {
              if (!consumeLongPress(event.currentTarget)) {
                activate()
              }
            }}
            onContextMenu={(event) => {
              event.preventDefault()
              event.stopPropagation()
              showMenu()
            }}
            onPointerDown={(event) => {
              event.stopPropagation()
              startLongPress(event, showMenu)
            }}
            status={chipStatus(chip)}
            type="button"
          >
            {chipBody(chip)}
          </ChipButton>
        </TooltipTrigger>
        <TooltipContent>{chipTooltip(chip)}</TooltipContent>
      </Tooltip>
    )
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
            <ChipButton
              aria-label={chipAriaLabel(chip)}
              aria-pressed={ref === null ? undefined : selected}
              className={chipClassName(chip, { selected })}
              onClick={activate}
              onPointerDown={(event) => event.stopPropagation()}
              status={chipStatus(chip)}
              type="button"
            >
              {chipBody(chip)}
            </ChipButton>
          </TooltipTrigger>
        </ContextMenuTrigger>
        <TooltipContent>{chipTooltip(chip)}</TooltipContent>
      </Tooltip>
      <ContextMenuContent className={CONTEXT_MENU_MIN_WIDTH}>
        <ChipMenuBody chip={chip} menus={menus} sha={sha} />
      </ContextMenuContent>
    </ContextMenu>
  )
}
