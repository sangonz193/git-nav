import type { PullRequestState } from "@workspace/ipc/generated/PullRequestState"
import { cn } from "@workspace/shadcn/lib/utils"
import {
  AppWindow,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
} from "lucide-react"

import {
  chipLabel,
  remoteState,
  splitRefLabel,
  syncCounts,
  worktreeChanges,
  type RowChip,
  type RowWorktree,
} from "./commit-graph"
import { CHIP_ICONS, REMOTE_STATE_ICONS } from "./commit-operations"

const PULL_REQUEST_ICONS = {
  open: GitPullRequest,
  draft: GitPullRequestDraft,
  merged: GitMerge,
  closed: GitPullRequestClosed,
}

const PULL_REQUEST_COLORS = {
  open: "text-[#34d399]",
  draft: "text-[#a1a1aa]",
  merged: "text-[#a78bfa]",
  closed: "text-[#f87171]",
}

const CHIP_ICON = "flex-none self-center"
const CHIP_METADATA = "text-[0.6875rem] tabular-nums"
const STASH_LABEL = "max-w-max flex-[1_1_0]"
const MUTED_REF_COLOR =
  "text-[color-mix(in_srgb,var(--commit-ref-color)_60%,var(--muted-foreground))]"

export function pullRequestIcon(state: PullRequestState, className?: string) {
  const Icon = PULL_REQUEST_ICONS[state]
  return <Icon className={className} />
}

function worktreeMarker(
  worktree: RowWorktree,
  checkedOut: boolean,
  inMenu: boolean,
) {
  const changes = worktreeChanges(worktree)
  return (
    <span
      className={cn(
        "commit-ref-worktree inline-flex flex-none items-center gap-[2px] self-center",
        MUTED_REF_COLOR,
        // The marker opens its worktree's menu, so its hit area spans the chip's height and the gaps beside it.
        !inMenu &&
          "relative before:absolute before:-inset-x-[3px] before:-inset-y-[8px] first:before:-left-[6px]",
      )}
      data-worktree-path={worktree.path}
      key={worktree.path}
    >
      <span
        className={cn(
          "relative inline-flex items-center",
          worktree.pendingOperation && [
            "mr-[2px] after:absolute after:-top-[2px] after:-right-[3px] after:size-[6px] after:rounded-[50%] after:bg-[#fbbf24]",
            inMenu ? "after:[box-shadow:0_0_0_1.5px_var(--popover)]"
            : checkedOut ?
              "after:[box-shadow:0_0_0_1.5px_color-mix(in_srgb,var(--commit-ref-color)_12%,var(--background))]"
            : "after:[box-shadow:0_0_0_1.5px_var(--background)]",
          ],
        )}
      >
        <AppWindow className={cn(CHIP_ICON, "size-[11px]")} />
      </span>
      {changes > 0 && (
        <span
          className={cn(
            "commit-ref-worktree-count font-bold text-[#fbbf24]",
            CHIP_METADATA,
          )}
        >
          {changes}
        </span>
      )}
    </span>
  )
}

export function pressedWorktree(target: EventTarget) {
  return (
    (target as Element).closest<HTMLElement>("[data-worktree-path]")?.dataset
      .worktreePath ?? null
  )
}

export function chipClassName(
  chip: RowChip | "more",
  { inMenu = false, selected = false } = {},
) {
  const more = chip === "more"
  const kind = more ? chip : chip.kind
  const current =
    !more &&
    chip.kind !== "stash" &&
    chip.kind !== "worktree" &&
    chip.ref.checkedOut
  // In a row only the checked-out ref keeps its box, so the commit message stays the strongest line.
  const quiet = !inMenu && !selected && !current
  return cn(
    "commit-ref inline-flex min-w-0 overflow-hidden rounded-[3px_5px_5px_3px] border pr-[4px] whitespace-nowrap pointer-coarse:min-h-[24px] pointer-coarse:px-[6px] pointer-coarse:py-[2px]",
    inMenu ? "py-px" : "py-0 text-xs leading-4",
    kind === "branch" && "commit-ref-branch",
    kind === "stash" && "commit-ref-stash",
    inMenu ? "max-w-[20rem]" : "cursor-pointer",
    (more || kind === "worktree") && "flex-none",
    !more &&
      !inMenu &&
      "shrink-0 last:shrink has-[+button[aria-haspopup]]:shrink",
    kind === "worktree" ?
      "items-center gap-[5px] self-center"
    : "items-baseline gap-[3px]",
    kind === "worktree" ? MUTED_REF_COLOR
    : kind === "remote" || more || quiet ? "text-muted-foreground"
    : "text-foreground",
    current ? "border-l-[5px] pl-[4px]" : "border-l-[3px] pl-[6px]",
    current && inMenu && "font-[650]",
    !more &&
      chip.kind === "worktree" &&
      !chip.worktree.branch &&
      "[border-left-style:dashed]",
    selected ? "border-[color-mix(in_srgb,var(--foreground)_45%,transparent)]"
    : current ?
      "border-[color-mix(in_srgb,var(--commit-ref-color)_30%,transparent)]"
    : quiet ? "border-transparent"
    : "border-[color-mix(in_srgb,var(--foreground)_12%,transparent)]",
    selected || current ? "border-l-(--commit-ref-color)"
    : more ? "border-l-[color-mix(in_srgb,var(--foreground)_28%,transparent)]"
    : kind === "remote" ?
      "border-l-[color-mix(in_srgb,var(--commit-ref-color)_55%,transparent)]"
    : "border-l-(--commit-ref-color)",
    selected ?
      "bg-[color-mix(in_srgb,var(--foreground)_18%,transparent)] translucent:bg-accent translucent:aria-expanded:bg-accent"
    : current ?
      "bg-[color-mix(in_srgb,var(--commit-ref-color)_12%,transparent)]"
    : quiet || kind === "remote" || kind === "tag" ? "bg-transparent"
    : "bg-[color-mix(in_srgb,var(--foreground)_6%,transparent)]",
    current ?
      "aria-expanded:bg-[color-mix(in_srgb,var(--commit-ref-color)_22%,transparent)]"
    : "aria-expanded:bg-[color-mix(in_srgb,var(--foreground)_14%,transparent)]",
    !inMenu &&
      (selected ?
        // Not media-gated: a touch tap can leave :hover stuck on the overflow trigger whose menu it opened.
        "[&:hover]:[&&]:bg-[color-mix(in_srgb,var(--foreground)_18%,transparent)] translucent:[&:hover]:[&&]:bg-accent"
      : current ?
        "hover:[&&]:bg-[color-mix(in_srgb,var(--commit-ref-color)_20%,transparent)]"
      : "hover:[&&]:bg-[color-mix(in_srgb,var(--foreground)_12%,transparent)]"),
  )
}

export function chipBody(chip: RowChip, { inMenu = false } = {}) {
  const Icon = CHIP_ICONS[chip.kind === "remote" ? "branch" : chip.kind]
  const ref =
    chip.kind === "stash" || chip.kind === "worktree" ? null : chip.ref
  // A ref name is distinguished by its tail, so the middle of it goes first. A stash message and a worktree
  // name read the other way round and keep their opening characters instead.
  const { start, end } =
    ref ? splitRefLabel(ref.label) : { start: chipLabel(chip), end: "" }
  const state = ref && remoteState(ref)
  const StateIcon = state && REMOTE_STATE_ICONS[state]
  const counts = ref && syncCounts(ref)
  // A worktree holding no branch is a chip of its own; one holding a branch is a marker inside that chip.
  const worktrees =
    chip.kind === "worktree" ? [chip.worktree] : (ref?.worktrees ?? [])
  return (
    <>
      {ref?.checkedOut && (
        <span className="flex-none rounded-[2px] bg-(--commit-ref-color) px-[3px] text-[0.625rem] leading-[1.4] font-bold tracking-[0.03em] text-[#09090b]">
          HEAD
        </span>
      )}
      {worktrees.map((worktree) =>
        worktreeMarker(worktree, ref?.checkedOut ?? false, inMenu),
      )}
      {chip.kind !== "worktree" && (
        <Icon
          className={cn(
            CHIP_ICON,
            "size-[12px]",
            chip.kind === "remote" ?
              MUTED_REF_COLOR
            : "text-(--commit-ref-color)",
          )}
        />
      )}
      <span
        className={cn(
          "flex min-w-0 overflow-hidden",
          inMenu && chip.kind === "stash" && STASH_LABEL,
        )}
      >
        <span className="min-w-0 overflow-hidden text-ellipsis whitespace-pre">
          {start}
        </span>
        {end && <span className="flex-none">{end}</span>}
      </span>
      {(StateIcon || counts) && (
        <span
          className={cn(
            "commit-ref-remote-state ml-[2px] inline-flex flex-none items-center gap-[2px] self-center",
            CHIP_METADATA,
            state === "gone" ? "text-[#fbbf24]" : "text-muted-foreground",
          )}
        >
          {StateIcon && <StateIcon className="size-[12px]" />}
          {counts}
        </span>
      )}
      {ref?.pullRequests.map((pullRequest) => (
        <span
          className={cn(
            "commit-ref-pull-request ml-[2px] inline-flex flex-none items-baseline gap-[2px] border-l border-l-[color-mix(in_srgb,var(--foreground)_14%,transparent)] pl-[5px] text-muted-foreground",
            CHIP_METADATA,
          )}
          key={pullRequest.url}
        >
          {pullRequestIcon(
            pullRequest.state,
            cn(
              CHIP_ICON,
              "size-[11px]",
              PULL_REQUEST_COLORS[pullRequest.state],
            ),
          )}
          {`#${pullRequest.number}`}
        </span>
      ))}
      {inMenu && chip.kind === "stash" && (
        <>
          {chip.entry.message && (
            <span
              className={cn("flex-none text-muted-foreground", CHIP_METADATA)}
            >
              {chip.entry.name}
            </span>
          )}
          {chip.entry.branch && (
            <span
              className={cn(
                "min-w-0 overflow-hidden text-ellipsis text-muted-foreground",
                CHIP_METADATA,
                STASH_LABEL,
              )}
            >
              {`· ${chip.entry.branch}`}
            </span>
          )}
        </>
      )}
    </>
  )
}
