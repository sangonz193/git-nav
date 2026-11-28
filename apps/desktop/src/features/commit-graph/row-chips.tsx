import { type WorktreeTarget } from "@/lib/navigation"
import type { ReactNode } from "react"
import { cn } from "@workspace/shadcn/lib/utils"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@workspace/shadcn/components/context-menu"
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@workspace/shadcn/components/dropdown-menu"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/shadcn/components/tooltip"
import {
  AppWindow,
  Archive,
  Cloud,
  CloudOff,
  CodeXml,
  Copy,
  ExternalLink,
  FileDiff,
  FilePen,
  FolderOpen,
  GitBranch,
  GitGraph,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Terminal,
} from "lucide-react"

import { refLabel } from "../diff/diff-title"
import {
  worktreeDisplayName,
  worktreeTooltip,
} from "../working-tree/working-tree-state"
import {
  chipKey,
  chipLabel,
  PULL_REQUEST_STATE_LABELS,
  refName,
  refRevision,
  refSelection,
  refSyncLabel,
  sameRef,
  splitRefLabel,
  syncDescription,
  worktreeChanges,
  worktreeDescription,
  worktreeTooltipFacts,
  type DisplayRef,
  type PullRequestState,
  type RowChip,
  type RowWorktree,
  type Selection,
  type StashChip,
  type StashEntry,
} from "./commit-graph"
import { LabelText, OperationMenuItems } from "./commit-operation-menu"
import {
  CHIP_ICONS,
  OPERATION_GROUPS,
  type Label,
  type OperationGroup,
  type OperationRequest,
  type RefMenuComponents,
  type RepositoryState,
} from "./commit-operations"

export type ChipMenuContext = {
  copyText: (value: string) => void
  openPullRequest: (url: string) => void
  openRefDiff: (ref: DisplayRef) => void
  openStashDiff: (entry: StashEntry) => void
  openWorkingTree: (worktree: RowWorktree) => void
  openWorktree: (path: string, target: WorktreeTarget) => void
  openWorktreeGraph: (worktree: RowWorktree) => void
  openWorktreeDiff: (worktree: RowWorktree) => void
  repository: RepositoryState | null
  selectRef: (ref: DisplayRef, sha: string) => void
  selectedRef: { ref: DisplayRef; sha: string } | null
  selection: Selection | null
  setRequest: (request: OperationRequest) => void
}

export const contextMenuComponents: RefMenuComponents = {
  Item: ContextMenuItem,
  Label: ContextMenuLabel,
  Separator: ContextMenuSeparator,
  Sub: ContextMenuSub,
  SubContent: ContextMenuSubContent,
  SubTrigger: ContextMenuSubTrigger,
}
export const dropdownMenuComponents: RefMenuComponents = {
  Item: DropdownMenuItem,
  Label: DropdownMenuLabel,
  Separator: DropdownMenuSeparator,
  Sub: DropdownMenuSub,
  SubContent: DropdownMenuSubContent,
  SubTrigger: DropdownMenuSubTrigger,
}
export const SELECTION_LABELS = {
  branch: "Branch",
  remote: "Remote branch",
  tag: "Tag",
}
// Destructive operations sit at the bottom of a menu, after anything that only reads the repository.
export const DANGER_GROUPS: OperationGroup[] = ["danger"]
export const SAFE_GROUPS = OPERATION_GROUPS.filter(
  (group) => !DANGER_GROUPS.includes(group),
)
const PULL_REQUEST_ICONS = {
  open: GitPullRequest,
  draft: GitPullRequestDraft,
  merged: GitMerge,
  closed: GitPullRequestClosed,
}

function pullRequestIcon(state: PullRequestState) {
  const Icon = PULL_REQUEST_ICONS[state]
  return <Icon />
}

export function menuHeader(
  { Label, Separator }: RefMenuComponents,
  name: Label,
  detail?: string | null,
) {
  return (
    <>
      <Label>
        <span className="block max-w-80 text-foreground">
          <LabelText label={name} />
        </span>
        {detail && (
          <span className="block max-w-80 truncate font-normal">{detail}</span>
        )}
      </Label>
      <Separator />
    </>
  )
}

function refMenuItems(
  menus: ChipMenuContext,
  ref: DisplayRef,
  sha: string,
  components: RefMenuComponents,
) {
  return (
    <>
      {menuHeader(
        components,
        { kind: ref.kind, name: refName(ref) },
        syncDescription(ref) ?? SELECTION_LABELS[ref.kind],
      )}
      {refMenuActions(menus, ref, sha, components)}
    </>
  )
}

export function refMenuActions(
  menus: ChipMenuContext,
  ref: DisplayRef,
  sha: string,
  components: RefMenuComponents,
  { showCompare = true }: { showCompare?: boolean } = {},
) {
  const { Item, Sub, SubContent, SubTrigger } = components
  const reference = refName(ref)
  const defaultBranch = menus.repository?.defaultBranch
  return (
    <>
      <OperationMenuItems
        components={components}
        groups={SAFE_GROUPS}
        onSelect={menus.setRequest}
        repository={menus.repository}
        source={menus.selection}
        target={refSelection(ref, sha)}
      />
      {showCompare && refRevision(ref) !== defaultBranch && (
        <Item onSelect={() => menus.openRefDiff(ref)}>
          <FileDiff />
          {`Compare with ${defaultBranch ? refLabel(defaultBranch) : "the default branch"}`}
        </Item>
      )}
      <Item onSelect={() => menus.copyText(reference)}>
        <Copy />
        {`Copy ${SELECTION_LABELS[ref.kind].toLowerCase()} name`}
      </Item>
      {ref.pullRequests.map((pullRequest) => (
        <Item
          key={pullRequest.url}
          onSelect={() => menus.openPullRequest(pullRequest.url)}
        >
          {pullRequestIcon(pullRequest.state)}
          {`Open pull request ${ref.pullRequests.length > 1 ? pullRequest.repository : ""}#${pullRequest.number}`}
        </Item>
      ))}
      {ref.worktrees.length > 0 && (
        <Sub>
          <SubTrigger>
            <ExternalLink />
            {ref.worktrees.length === 1 && !ref.worktrees[0].isCurrent ?
              <LabelText
                label={{
                  before: "Open ",
                  kind: "worktree",
                  name: ref.worktrees[0].name,
                  after: " in",
                }}
              />
            : "Open in"}
          </SubTrigger>
          <SubContent>
            {ref.worktrees.flatMap((worktree) => {
              const suffix =
                ref.worktrees.length > 1 ? ` (${worktree.name})` : ""
              return [
                worktree.isCurrent ? null : (
                  <Item
                    key={`${worktree.path}-graph`}
                    onSelect={() => menus.openWorktreeGraph(worktree)}
                  >
                    <GitGraph />
                    {`Graph tab${suffix}`}
                  </Item>
                ),
                <Item
                  key={`${worktree.path}-vscode`}
                  onSelect={() => menus.openWorktree(worktree.path, "vscode")}
                >
                  <CodeXml />
                  {`VS Code${suffix}`}
                </Item>,
                <Item
                  key={`${worktree.path}-terminal`}
                  onSelect={() => menus.openWorktree(worktree.path, "terminal")}
                >
                  <Terminal />
                  {`Terminal${suffix}`}
                </Item>,
                <Item
                  key={`${worktree.path}-finder`}
                  onSelect={() => menus.openWorktree(worktree.path, "finder")}
                >
                  <FolderOpen />
                  {`File manager${suffix}`}
                </Item>,
              ]
            })}
          </SubContent>
        </Sub>
      )}
      {ref.worktrees.map((worktree) => (
        <Item
          key={`${worktree.path}-working-tree`}
          onSelect={() => menus.openWorkingTree(worktree)}
        >
          <FilePen />
          {ref.worktrees.length > 1 ?
            `Stage and commit (${worktree.name})`
          : "Stage and commit"}
        </Item>
      ))}
      {ref.worktrees.map((worktree) => (
        <Item
          key={`${worktree.path}-copy-path`}
          onSelect={() => menus.copyText(worktree.path)}
        >
          <Copy />
          {ref.worktrees.length > 1 ?
            `Copy path (${worktree.name})`
          : "Copy path"}
        </Item>
      ))}
      <OperationMenuItems
        components={components}
        groups={DANGER_GROUPS}
        onSelect={menus.setRequest}
        repository={menus.repository}
        separator="before"
        source={menus.selection}
        target={refSelection(ref, sha)}
      />
    </>
  )
}

function refMenuEntry(
  menus: ChipMenuContext,
  ref: DisplayRef,
  sha: string,
  key: string,
  components: RefMenuComponents,
) {
  const { Item, Sub, SubContent, SubTrigger } = components
  return (
    <Sub key={key}>
      <SubTrigger>
        <LabelText label={{ kind: ref.kind, name: ref.label }} />
      </SubTrigger>
      <SubContent>
        <Item onSelect={() => menus.selectRef(ref, sha)}>
          <GitBranch />
          {`Select ${refName(ref)}`}
        </Item>
        {refMenuItems(menus, ref, sha, components)}
      </SubContent>
    </Sub>
  )
}

function stashMenuItems(
  menus: ChipMenuContext,
  entry: StashEntry,
  components: RefMenuComponents,
) {
  const { Item } = components
  return (
    <>
      {menuHeader(
        components,
        { kind: "stash", name: entry.name },
        entry.message,
      )}
      <OperationMenuItems
        components={components}
        groups={SAFE_GROUPS}
        onSelect={menus.setRequest}
        repository={menus.repository}
        source={null}
        target={{ kind: "stash", entry }}
      />
      <Item onSelect={() => menus.openStashDiff(entry)}>
        <FileDiff />
        Show stashed changes
      </Item>
      <OperationMenuItems
        components={components}
        groups={DANGER_GROUPS}
        onSelect={menus.setRequest}
        repository={menus.repository}
        separator="before"
        source={null}
        target={{ kind: "stash", entry }}
      />
    </>
  )
}

export function stashMenuEntry(
  menus: ChipMenuContext,
  chip: StashChip,
  components: RefMenuComponents,
) {
  const { entry } = chip
  const { Sub, SubContent, SubTrigger } = components
  return (
    <Sub key={chipKey(chip)}>
      <SubTrigger>
        <LabelText
          label={{
            kind: "stash",
            name: `${entry.name}${entry.branch ? ` · ${entry.branch}` : ""}`,
          }}
        />
      </SubTrigger>
      <SubContent>{stashMenuItems(menus, entry, components)}</SubContent>
    </Sub>
  )
}

function chipMenuItems(
  menus: ChipMenuContext,
  chip: RowChip,
  sha: string,
  components: RefMenuComponents,
) {
  if (chip.kind === "stash") {
    return stashMenuItems(menus, chip.entry, components)
  }
  return chip.kind === "worktree" ?
      worktreeMenuItems(menus, chip.worktree, components)
    : refMenuItems(menus, chip.ref, sha, components)
}

export function chipMenuEntry(
  menus: ChipMenuContext,
  chip: RowChip,
  sha: string,
  components: RefMenuComponents,
) {
  if (chip.kind === "stash") {
    return stashMenuEntry(menus, chip, components)
  }
  return chip.kind === "worktree" ?
      worktreeMenuEntry(menus, chip.worktree, components)
    : refMenuEntry(menus, chip.ref, sha, chipKey(chip), components)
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

function worktreeOpenItems(
  menus: ChipMenuContext,
  worktree: RowWorktree,
  { Item, Sub, SubContent, SubTrigger }: RefMenuComponents,
) {
  return (
    <Sub>
      <SubTrigger>
        <ExternalLink />
        Open in
      </SubTrigger>
      <SubContent>
        {!worktree.isCurrent && (
          <Item onSelect={() => menus.openWorktreeGraph(worktree)}>
            <GitGraph />
            Graph tab
          </Item>
        )}
        <Item onSelect={() => menus.openWorktree(worktree.path, "vscode")}>
          <CodeXml />
          VS Code
        </Item>
        <Item onSelect={() => menus.openWorktree(worktree.path, "terminal")}>
          <Terminal />
          Terminal
        </Item>
        <Item onSelect={() => menus.openWorktree(worktree.path, "finder")}>
          <FolderOpen />
          File manager
        </Item>
      </SubContent>
    </Sub>
  )
}

function worktreeMenuItems(
  menus: ChipMenuContext,
  worktree: RowWorktree,
  components: RefMenuComponents,
) {
  const { Item } = components
  const changes = worktreeChanges(worktree)
  return (
    <>
      {menuHeader(
        components,
        { kind: "worktree", name: worktreeDisplayName(worktree) },
        worktreeDescription(worktree),
      )}
      {changes > 0 && (
        <Item onSelect={() => menus.openWorktreeDiff(worktree)}>
          <FileDiff />
          {`Show ${changes} uncommitted change${changes === 1 ? "" : "s"}`}
        </Item>
      )}
      <Item onSelect={() => menus.openWorkingTree(worktree)}>
        <FilePen />
        Stage and commit
      </Item>
      <Item onSelect={() => menus.copyText(worktree.path)}>
        <Copy />
        Copy path
      </Item>
      {worktreeOpenItems(menus, worktree, components)}
    </>
  )
}

function worktreeMenuEntry(
  menus: ChipMenuContext,
  worktree: RowWorktree,
  components: RefMenuComponents,
) {
  const { Sub, SubContent, SubTrigger } = components
  return (
    <Sub key={worktree.path}>
      <SubTrigger>
        <LabelText
          label={{ kind: "worktree", name: worktreeDisplayName(worktree) }}
        />
      </SubTrigger>
      <SubContent>{worktreeMenuItems(menus, worktree, components)}</SubContent>
    </Sub>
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
        {chipMenuItems(menus, chip, sha, contextMenuComponents)}
      </ContextMenuContent>
    </ContextMenu>
  )
}
