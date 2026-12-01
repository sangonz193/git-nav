import {
  CodeXml,
  Copy,
  ExternalLink,
  FileDiff,
  FilePen,
  FolderOpen,
  GitCompareArrows,
  GitGraph,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Terminal,
} from "lucide-react"
import {
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@workspace/shadcn/components/context-menu"
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@workspace/shadcn/components/dropdown-menu"
import { cn } from "@workspace/shadcn/lib/utils"
import { Fragment, type ReactNode } from "react"

import { worktreeDisplayName } from "../working-tree/working-tree-state"
import {
  chipKey,
  refName,
  refRevision,
  refSelection,
  sameRef,
  syncDescription,
  worktreeChanges,
  worktreeDescription,
  type CommitSelection,
  type DisplayRef,
  type PullRequestState,
  type RowChip,
  type RowWorktree,
  type Selection,
  type StashEntry,
} from "./commit-graph"
import { LabelText } from "./commit-operation-menu"
import { ComparePicker } from "./ref-picker"
import {
  applicableOperations,
  CHIP_ICONS,
  selectionLabel,
  type Label,
  type Operand,
  type OperationRequest,
  type RefMenuComponents,
} from "./commit-operations"
import type { ChipMenuContext } from "./row-chips"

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

type OperationEntry = ReturnType<typeof applicableOperations>[number]

export function operationItems(
  { Item }: RefMenuComponents,
  entries: OperationEntry[],
  onSelect: (request: OperationRequest) => void,
) {
  return entries.map(({ operation, request, unavailable }) => {
    const Icon = operation.icon
    return (
      <Item
        className={cn(operation.destructive && "text-destructive")}
        disabled={unavailable !== null}
        key={operation.id}
        // The menu closes on the same gesture that picks an item, so a dialog opened here would still be under
        // the pointer when the click that follows lands and would take that click as a dismissal.
        onSelect={() => window.setTimeout(() => onSelect(request))}
      >
        <Icon />
        <LabelText label={unavailable ?? operation.label(request)} />
      </Item>
    )
  })
}

type Choice = { key: string; label: Label; onSelect: () => void }

// Variations of one action share a submenu once there is more than one, so the menu lists the action once.
function choiceItems(
  { Item, Sub, SubContent, SubTrigger }: RefMenuComponents,
  icon: ReactNode,
  action: string,
  candidates: (Choice | false | null)[],
) {
  const choices = candidates.filter(
    (choice) => choice !== false && choice !== null,
  )
  if (choices.length === 1) {
    const [{ label, onSelect }] = choices
    return (
      <Item onSelect={onSelect}>
        {icon}
        <LabelText
          label={
            typeof label === "string" ?
              `${action} ${label}`
            : { ...label, before: `${action} ` }
          }
        />
      </Item>
    )
  }
  if (choices.length === 0) {
    return null
  }
  return (
    <Sub>
      <SubTrigger>
        {icon}
        {action}
      </SubTrigger>
      <SubContent>
        {choices.map(({ key, label, onSelect }) => (
          <Item key={key} onSelect={onSelect}>
            <LabelText label={label} />
          </Item>
        ))}
      </SubContent>
    </Sub>
  )
}

// A menu is split by what its items act on. Each section names its object once, so its items read as verbs,
// and keeps its destructive items last so they sit apart from the rest without leaving the object they act on.
type Section = { key: string; content: ReactNode }

function joinSections(
  { Separator }: RefMenuComponents,
  sections: (Section | null)[],
) {
  return sections
    .filter((section) => section !== null)
    .map((section, index) => (
      <Fragment key={section.key}>
        {index > 0 && <Separator />}
        {section.content}
      </Fragment>
    ))
}

function sectionHeader(
  { Label }: RefMenuComponents,
  name: Label,
  detail?: string | null,
) {
  return (
    <Label>
      <span className="block max-w-80 text-foreground">
        <LabelText label={name} />
      </span>
      {detail && (
        <span className="block max-w-80 truncate font-normal">{detail}</span>
      )}
    </Label>
  )
}

function operations(menus: ChipMenuContext, target: Operand) {
  return menus.repository ?
      applicableOperations(menus.repository, menus.selection, target)
    : []
}

function sectionOperations(entries: OperationEntry[]) {
  const own = entries.filter(({ operation }) => operation.group !== "selection")
  return {
    danger: own.filter(({ operation }) => operation.group === "danger"),
    safe: own.filter(({ operation }) => operation.group !== "danger"),
  }
}

function selectionSection(
  menus: ChipMenuContext,
  target: Operand,
  components: RefMenuComponents,
) {
  const { Label } = components
  const entries = operations(menus, target).filter(
    ({ operation }) => operation.group === "selection",
  )
  if (!menus.selection || entries.length === 0) {
    return null
  }
  return {
    key: "selection",
    content: (
      <>
        <Label>
          <span className="flex max-w-80 text-foreground">
            <span className="shrink-0 whitespace-pre">With selected </span>
            <LabelText label={selectionLabel(menus.selection)} />
          </span>
        </Label>
        {operationItems(components, entries, menus.setRequest)}
      </>
    ),
  }
}

function worktreeSection(
  menus: ChipMenuContext,
  worktree: RowWorktree,
  components: RefMenuComponents,
) {
  const { Item, Sub, SubContent, SubTrigger } = components
  const changes = worktreeChanges(worktree)
  // Stashing works on the checkout this graph belongs to, which is the current worktree.
  const stash =
    worktree.isCurrent ?
      sectionOperations(operations(menus, { kind: "worktree" })).safe
    : []
  return {
    key: `worktree-${worktree.path}`,
    content: (
      <>
        {sectionHeader(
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
        <Sub>
          <SubTrigger>
            <GitCompareArrows />
            Compare with
          </SubTrigger>
          <SubContent>
            <ComparePicker
              branch={worktree.branch}
              components={components}
              exclude={worktree.branch ? `refs/heads/${worktree.branch}` : null}
              menus={menus}
              onPick={(revision) => menus.openWorktreeDiff(worktree, revision)}
              sha={worktree.head}
              upstream={null}
            />
          </SubContent>
        </Sub>
        <Item onSelect={() => menus.openWorkingTree(worktree)}>
          <FilePen />
          Stage and commit
        </Item>
        {operationItems(components, stash, menus.setRequest)}
        {!worktree.isCurrent && (
          <Item onSelect={() => menus.openWorktreeGraph(worktree)}>
            <GitGraph />
            Open Graph
          </Item>
        )}
        <Sub>
          <SubTrigger>
            <ExternalLink />
            Open in
          </SubTrigger>
          <SubContent>
            <Item onSelect={() => menus.openWorktree(worktree.path, "vscode")}>
              <CodeXml />
              VS Code
            </Item>
            <Item
              onSelect={() => menus.openWorktree(worktree.path, "terminal")}
            >
              <Terminal />
              Terminal
            </Item>
            <Item onSelect={() => menus.openWorktree(worktree.path, "finder")}>
              <FolderOpen />
              File manager
            </Item>
          </SubContent>
        </Sub>
        <Item onSelect={() => menus.copyText(worktree.path)}>
          <Copy />
          Copy path
        </Item>
      </>
    ),
  }
}

function refSection(
  menus: ChipMenuContext,
  ref: DisplayRef,
  sha: string,
  components: RefMenuComponents,
  inSheet: boolean,
) {
  const { Item, Sub, SubContent, SubTrigger } = components
  const Icon = CHIP_ICONS[ref.kind]
  const entries = operations(menus, refSelection(ref, sha))
  const { danger, safe } = sectionOperations(entries)
  const selected =
    menus.selectedRef !== null &&
    sameRef(menus.selectedRef.ref, ref) &&
    menus.selectedRef.sha === sha
  return {
    ids: entries.map(({ operation }) => operation.id),
    section: {
      key: `ref-${ref.kind}-${ref.label}`,
      content: (
        <>
          {sectionHeader(
            components,
            { kind: ref.kind, name: refName(ref) },
            syncDescription(ref) ?? SELECTION_LABELS[ref.kind],
          )}
          {!inSheet && (
            <Item onSelect={() => menus.selectRef(ref, sha)}>
              <Icon />
              {selected ? "Clear selection" : "Select"}
            </Item>
          )}
          <Sub>
            <SubTrigger>
              <GitCompareArrows />
              Compare with
            </SubTrigger>
            <SubContent>
              <ComparePicker
                branch={ref.kind === "branch" ? refName(ref) : null}
                components={components}
                exclude={refRevision(ref)}
                menus={menus}
                onPick={(revision) => menus.openRefDiff(ref, revision)}
                sha={sha}
                upstream={
                  ref.sync?.isGone ? null : (ref.sync?.upstream ?? null)
                }
              />
            </SubContent>
          </Sub>
          {ref.pullRequests.map((pullRequest) => (
            <Item
              key={pullRequest.url}
              onSelect={() => menus.openPullRequest(pullRequest.url)}
            >
              {pullRequestIcon(pullRequest.state)}
              {`Open pull request ${ref.pullRequests.length > 1 ? pullRequest.repository : ""}#${pullRequest.number}`}
            </Item>
          ))}
          {operationItems(components, safe, menus.setRequest)}
          <Item onSelect={() => menus.copyText(refName(ref))}>
            <Copy />
            Copy name
          </Item>
          {operationItems(components, danger, menus.setRequest)}
        </>
      ),
    },
  }
}

function commitSection(
  menus: ChipMenuContext,
  target: CommitSelection,
  components: RefMenuComponents,
  {
    exclude = [],
    inSheet = false,
    select,
  }: { exclude?: string[]; inSheet?: boolean; select?: ReactNode } = {},
) {
  const { Item } = components
  const single = target.commits.length === 1
  const { danger, safe } = sectionOperations(
    operations(menus, target).filter(
      ({ operation }) => !exclude.includes(operation.id),
    ),
  )
  return {
    key: "commit",
    content: (
      <>
        {sectionHeader(
          components,
          single ?
            { kind: "commit", name: target.tip.hash.slice(0, 8) }
          : `${target.commits.length} commits`,
          single ? target.tip.subject || "(no subject)" : null,
        )}
        {select}
        {!inSheet && (
          <Item
            onSelect={() =>
              single ?
                menus.openCommitDiff(target.tip)
              : menus.openRangeDiff(target)
            }
          >
            <FileDiff />
            {single ? "Show diff" : "Show combined diff"}
          </Item>
        )}
        {operationItems(components, safe, menus.setRequest)}
        {choiceItems(components, <Copy />, "Copy", [
          {
            key: "sha",
            label: single ? "SHA" : "tip SHA",
            onSelect: () => menus.copyText(target.tip.hash),
          },
          single && {
            key: "subject",
            label: "Subject",
            onSelect: () => menus.copyText(target.tip.subject),
          },
        ])}
        {operationItems(components, danger, menus.setRequest)}
      </>
    ),
  }
}

function stashSection(
  menus: ChipMenuContext,
  entry: StashEntry,
  components: RefMenuComponents,
) {
  const { Item } = components
  const { danger, safe } = sectionOperations(
    operations(menus, { kind: "stash", entry }),
  )
  return {
    key: `stash-${entry.sha}`,
    content: (
      <>
        {sectionHeader(
          components,
          { kind: "stash", name: entry.name },
          entry.message,
        )}
        <Item onSelect={() => menus.openStashDiff(entry)}>
          <FileDiff />
          Show stashed changes
        </Item>
        {operationItems(components, safe, menus.setRequest)}
        {operationItems(components, danger, menus.setRequest)}
      </>
    ),
  }
}

// Chip submenus inside a row menu omit the commit to avoid duplicating its actions.
export function chipMenuSections(
  menus: ChipMenuContext,
  chip: RowChip,
  sha: string,
  components: RefMenuComponents,
  includeCommit: boolean,
) {
  const { Item } = components
  if (chip.kind === "stash") {
    return joinSections(components, [
      stashSection(menus, chip.entry, components),
    ])
  }
  const ref = chip.kind === "worktree" ? null : chip.ref
  const worktrees =
    chip.kind === "worktree" ? [chip.worktree] : chip.ref.worktrees
  const refPart = ref && refSection(menus, ref, sha, components, false)
  const commit = includeCommit ? menus.commitTarget(sha) : null
  const selectionTarget = ref ? refSelection(ref, sha) : commit
  const nested = [
    ...(ref ? worktrees : []).map((worktree) =>
      submenu(
        components,
        { kind: "worktree", name: worktreeDisplayName(worktree) },
        worktreeSection(menus, worktree, components),
      ),
    ),
    commit &&
      submenu(
        components,
        { kind: "commit", name: commit.tip.hash.slice(0, 8) },
        commitSection(menus, commit, components, {
          exclude: refPart?.ids,
          select: (
            <Item onSelect={() => menus.selectCommit(commit.tip)}>
              <CHIP_ICONS.commit />
              Select
            </Item>
          ),
        }),
      ),
  ].filter(Boolean)
  return joinSections(components, [
    selectionTarget && selectionSection(menus, selectionTarget, components),
    refPart?.section ?? worktreeSection(menus, worktrees[0], components),
    nested.length > 0 ? { key: "nested", content: nested } : null,
  ])
}

function submenu(
  { Sub, SubContent, SubTrigger }: RefMenuComponents,
  label: Label,
  section: Section,
) {
  return (
    <Sub key={section.key}>
      <SubTrigger>
        <LabelText label={label} />
      </SubTrigger>
      <SubContent>{section.content}</SubContent>
    </Sub>
  )
}

export function chipMenuEntry(
  menus: ChipMenuContext,
  chip: RowChip,
  sha: string,
  components: RefMenuComponents,
) {
  const { Sub, SubContent, SubTrigger } = components
  const label: Label =
    chip.kind === "stash" ?
      {
        kind: "stash",
        name: `${chip.entry.name}${chip.entry.branch ? ` · ${chip.entry.branch}` : ""}`,
      }
    : chip.kind === "worktree" ?
      { kind: "worktree", name: worktreeDisplayName(chip.worktree) }
    : { kind: chip.ref.kind, name: chip.ref.label }
  return (
    <Sub key={chipKey(chip)}>
      <SubTrigger>
        <LabelText label={label} />
      </SubTrigger>
      <SubContent>
        {chipMenuSections(menus, chip, sha, components, false)}
      </SubContent>
    </Sub>
  )
}

export function rowMenuSections(
  menus: ChipMenuContext,
  commitTarget: CommitSelection,
  chips: RowChip[],
  sha: string,
  components: RefMenuComponents,
  select: ReactNode,
) {
  const clickedCommit =
    commitTarget.commits.length > 1 ? menus.commitTarget(sha)! : null
  return joinSections(components, [
    selectionSection(menus, commitTarget, components),
    commitSection(menus, commitTarget, components, { select }),
    clickedCommit && {
      key: "clicked-commit",
      content: submenu(
        components,
        { kind: "commit", name: clickedCommit.tip.hash.slice(0, 8) },
        commitSection(menus, clickedCommit, components),
      ),
    },
    chips.length > 0 ?
      {
        key: "chips",
        content: chips.map((chip) =>
          chipMenuEntry(menus, chip, sha, components),
        ),
      }
    : null,
  ])
}

// The sheet header already offers the selection's default diff.
export function selectionSections(
  menus: ChipMenuContext,
  selection: Selection,
  components: RefMenuComponents,
) {
  if (selection.kind === "commits") {
    return joinSections(components, [
      commitSection(menus, selection, components, { inSheet: true }),
    ])
  }
  const refPart = refSection(
    menus,
    selection.ref,
    selection.sha,
    components,
    true,
  )
  const commit = menus.commitTarget(selection.sha)
  return joinSections(components, [
    ...selection.ref.worktrees.map((worktree) =>
      worktreeSection(menus, worktree, components),
    ),
    refPart.section,
    commit &&
      commitSection(menus, commit, components, {
        exclude: refPart.ids,
        inSheet: true,
      }),
  ])
}
