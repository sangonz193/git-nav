import type { StashEntry } from "@workspace/ipc/generated/StashEntry"
import {
  ChevronRight,
  CodeXml,
  Copy,
  ExternalLink,
  FileDiff,
  FilePen,
  FolderOpen,
  GitCompareArrows,
  GitGraph,
  MousePointerClick,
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@workspace/shadcn/components/dropdown-menu"
import { cn } from "@workspace/shadcn/lib/utils"
import { useIsMobile } from "@workspace/shadcn/hooks/use-mobile"
import {
  createContext,
  Fragment,
  useContext,
  useId,
  type ReactNode,
} from "react"

import {
  worktreeDisplayName,
  worktreeName,
} from "../working-tree/working-tree-state"
import {
  chipKey,
  REF_LABELS,
  refName,
  refRevision,
  refSelection,
  sameRef,
  syncDescription,
  worktreeChanges,
  worktreeDescription,
  type CommitSelection,
  type DisplayRef,
  type RowChip,
  type RowWorktree,
  type Selection,
} from "./commit-graph"
import { pullRequestIcon } from "./chip-body"
import { ChipMenuTrigger } from "./chip-menu-trigger"
import { LabelText } from "./commit-operation-menu"
import { MenuSheetPage } from "./menu-sheet"
import { useMenuSheet } from "./menu-sheet-context"
import { BranchPicker, ComparePicker } from "./ref-picker"
import {
  applicableOperations,
  CHIP_ICONS,
  labelText,
  selectionLabel,
  type NameKind,
  type Label,
  type Operand,
  type OperationRequest,
  type RefMenuComponents,
} from "./commit-operations"
import type { ChipMenuContext } from "./row-chips"
import {
  CONTEXT_MENU_MIN_WIDTH,
  DROPDOWN_MENU_MIN_WIDTH,
} from "@/lib/menu-width"

// Icons stay muted so the labels carry the menu; destructive items override it to keep their colour.
const MUTED_ICONS = "[&_svg:not(:where(.commit-ref_*))]:text-muted-foreground"

export const contextMenuComponents: RefMenuComponents = {
  Item: ({ className, ...props }) => (
    <ContextMenuItem className={cn(MUTED_ICONS, className)} {...props} />
  ),
  Label: ContextMenuLabel,
  Separator: ContextMenuSeparator,
  Sub: ContextMenuSub,
  SubContent: (props) => (
    <ContextMenuSubContent className={CONTEXT_MENU_MIN_WIDTH} {...props} />
  ),
  SubTrigger: (props) => (
    <ContextMenuSubTrigger className={MUTED_ICONS} {...props} />
  ),
}
export const dropdownMenuComponents: RefMenuComponents = {
  Item: ({ className, ...props }) => (
    <DropdownMenuItem className={cn(MUTED_ICONS, className)} {...props} />
  ),
  Label: DropdownMenuLabel,
  Separator: DropdownMenuSeparator,
  Sub: DropdownMenuSub,
  SubContent: (props) => (
    <DropdownMenuSubContent className={DROPDOWN_MENU_MIN_WIDTH} {...props} />
  ),
  SubTrigger: (props) => (
    <DropdownMenuSubTrigger className={MUTED_ICONS} {...props} />
  ),
}
// A submenu in the sheet opens as a dropdown beside its row, and everything inside it is a menu item.
const InDropdown = createContext(false)
// On a phone a submenu is a page of the menu sheet instead, named by the id this holds.
const SheetSubmenu = createContext<string | null>(null)

export const listMenuComponents: RefMenuComponents = {
  Item: (props) => {
    const { children, className, disabled, onSelect, title } = props
    const sheet = useMenuSheet()
    if (useContext(InDropdown)) {
      return <dropdownMenuComponents.Item {...props} />
    }
    return (
      <button
        className={cn("commit-graph-details-action", className)}
        disabled={disabled}
        onClick={() => {
          onSelect?.()
          sheet?.close()
        }}
        title={title}
        type="button"
      >
        {children}
      </button>
    )
  },
  Label: ({ children }) =>
    useContext(InDropdown) ?
      <dropdownMenuComponents.Label>{children}</dropdownMenuComponents.Label>
    : <div className="commit-graph-details-action-heading">{children}</div>,
  Separator: () =>
    useContext(InDropdown) ?
      <dropdownMenuComponents.Separator />
    : <hr className="commit-graph-details-separator" />,
  Sub: ({ children }) => {
    const id = useId()
    const mobile = useIsMobile()
    if (useContext(InDropdown)) {
      return <dropdownMenuComponents.Sub>{children}</dropdownMenuComponents.Sub>
    }
    return mobile ?
        <SheetSubmenu.Provider value={id}>{children}</SheetSubmenu.Provider>
      : <DropdownMenu>{children}</DropdownMenu>
  },
  SubContent: ({ children }) => {
    const page = useContext(SheetSubmenu)
    if (useContext(InDropdown)) {
      return (
        <dropdownMenuComponents.SubContent>
          {children}
        </dropdownMenuComponents.SubContent>
      )
    }
    if (page !== null) {
      return <MenuSheetPage id={page}>{children}</MenuSheetPage>
    }
    return (
      <DropdownMenuContent
        align="start"
        className={DROPDOWN_MENU_MIN_WIDTH}
        side="left"
      >
        <InDropdown.Provider value>{children}</InDropdown.Provider>
      </DropdownMenuContent>
    )
  },
  SubTrigger: ({ children, ...props }) => {
    const page = useContext(SheetSubmenu)
    const sheet = useMenuSheet()
    if (useContext(InDropdown)) {
      return (
        <dropdownMenuComponents.SubTrigger {...props}>
          {children}
        </dropdownMenuComponents.SubTrigger>
      )
    }
    if (page !== null && sheet) {
      return (
        <button
          aria-describedby={props["aria-describedby"]}
          aria-haspopup="dialog"
          aria-label={props["aria-label"]}
          className="commit-graph-details-action"
          onClick={() => sheet.push({ id: page, title: children })}
          type="button"
        >
          {children}
          <ChevronRight className="ml-auto" />
        </button>
      )
    }
    return (
      <DropdownMenuTrigger asChild>
        <button className="commit-graph-details-action" type="button">
          {children}
          <ChevronRight className="ml-auto" />
        </button>
      </DropdownMenuTrigger>
    )
  },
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
        className={cn(
          operation.destructive && "text-destructive [&_svg]:text-destructive!",
        )}
        disabled={unavailable !== null}
        key={operation.id}
        // The menu closes on the same gesture that picks an item, so a dialog opened here would still be under
        // the pointer when the click that follows lands and would take that click as a dismissal.
        onSelect={() => window.setTimeout(() => onSelect(request))}
      >
        <Icon />
        {unavailable ?
          <span className="flex min-w-0 flex-col">
            <LabelText label={operation.label(request)} />
            <span className="text-xs text-muted-foreground">
              <LabelText label={unavailable} />
            </span>
          </span>
        : <LabelText label={operation.label(request)} />}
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

type ObjectMenu = {
  danger: ReactNode[]
  into: ReactNode[]
  key: string
  label: string
  own: ReactNode[]
  title: ReactNode
}

function objectTitle(
  { Label }: RefMenuComponents,
  name: Label,
  facts: (string | null | false | undefined)[],
) {
  const detail = facts.filter(Boolean).join(" · ")
  const kind = typeof name === "string" ? undefined : name.kind
  const Icon = kind && CHIP_ICONS[kind]
  return (
    <Label>
      <span className="flex flex-col gap-1 pt-1.5 pb-2">
        <span className="flex items-center gap-2 text-[15px] font-semibold text-foreground [&_svg]:size-4 [&_svg]:shrink-0">
          {Icon && <Icon />}
          <LabelText
            label={
              typeof name === "string" ? name : { ...name, kind: undefined }
            }
          />
        </span>
        {detail && (
          <span className={cn("max-w-80 truncate font-normal", Icon && "pl-6")}>
            {detail}
          </span>
        )}
      </span>
    </Label>
  )
}

function groupLabel({ Label }: RefMenuComponents, text: ReactNode) {
  return (
    <Label>
      <span className="text-[11px] tracking-wider uppercase">{text}</span>
    </Label>
  )
}

function renderMenu(
  components: RefMenuComponents,
  menu: ObjectMenu,
  {
    nested = [],
    selection = null,
  }: { nested?: ReactNode[]; selection?: ReactNode } = {},
) {
  const { Separator } = components
  const blocks = Object.entries({
    title: menu.title,
    selection,
    own: (
      <>
        {groupLabel(components, menu.label)}
        {menu.own}
      </>
    ),
    into: menu.into.length > 0 && (
      <>
        {groupLabel(components, "Into a branch")}
        {menu.into}
      </>
    ),
    nested: nested.length > 0 && nested,
    danger: menu.danger.length > 0 && menu.danger,
  }).filter(([, block]) => Boolean(block))
  return blocks.map(([key, block], index) => (
    <Fragment key={key}>
      {index > 0 && <Separator />}
      {block}
    </Fragment>
  ))
}

const SUBMENU_NOUNS: Partial<Record<NameKind, string>> = {
  ...REF_LABELS,
  commit: "Commit",
  worktree: "Worktree",
}

function submenu(
  components: RefMenuComponents,
  menu: ObjectMenu & { trigger: Label },
  selection: ReactNode = null,
) {
  const { Sub, SubContent, SubTrigger } = components
  const kind = typeof menu.trigger === "string" ? undefined : menu.trigger.kind
  const trigger =
    typeof menu.trigger === "string" ? menu.trigger : menu.trigger.name
  const Icon = kind && CHIP_ICONS[kind]
  return (
    <Sub key={menu.key}>
      <SubTrigger>
        {Icon && <Icon />}
        <LabelText
          label={
            kind ?
              { before: `${SUBMENU_NOUNS[kind]} `, name: trigger }
            : trigger
          }
        />
      </SubTrigger>
      <SubContent>{renderMenu(components, menu, { selection })}</SubContent>
    </Sub>
  )
}

function operations(menus: ChipMenuContext, target: Operand) {
  return menus.repository ?
      applicableOperations(menus.repository, menus.selection, target)
    : []
}

function splitOperations(
  menus: ChipMenuContext,
  components: RefMenuComponents,
  entries: OperationEntry[],
  stackParent: string | null = null,
) {
  const { Sub, SubContent, SubTrigger } = components
  const pick = (test: (group: string) => boolean) => {
    const picked = entries.filter(({ operation }) => test(operation.group))
    return [
      ...picked
        .filter(({ operation }) => operation.picksBranch)
        .map(({ operation, request }) => {
          const Icon = operation.icon
          return (
            <Sub key={operation.id}>
              <SubTrigger>
                <span
                  className={cn(
                    "contents",
                    operation.destructive &&
                      "text-destructive [&_svg]:text-destructive!",
                  )}
                >
                  <Icon />
                  <LabelText label={operation.label(request)} />
                </span>
              </SubTrigger>
              <SubContent>
                <BranchPicker
                  components={components}
                  menus={menus}
                  request={request}
                  stackParent={stackParent}
                />
              </SubContent>
            </Sub>
          )
        }),
      ...operationItems(
        components,
        picked.filter(({ operation }) => !operation.picksBranch),
        menus.setRequest,
      ),
    ]
  }
  return {
    danger: pick((group) => group === "danger"),
    into: pick((group) => group === "integrate"),
    own: pick(
      (group) =>
        group !== "danger" && group !== "integrate" && group !== "selection",
    ),
  }
}

function selectionGroup(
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
  return (
    <>
      {groupLabel(components, "With selected")}
      <Label>
        <span className="-mt-1.5 block font-normal">
          {labelText(selectionLabel(menus.selection))}
        </span>
      </Label>
      {operationItems(components, entries, menus.setRequest)}
    </>
  )
}

function worktreeMenu(
  menus: ChipMenuContext,
  worktree: RowWorktree,
  components: RefMenuComponents,
) {
  const { Item, Sub, SubContent, SubTrigger } = components
  const changes = worktreeChanges(worktree)
  // Stashing works on the checkout this graph belongs to, which is the current worktree.
  const stash =
    worktree.isCurrent ?
      splitOperations(
        menus,
        components,
        operations(menus, { kind: "worktree" }),
      ).own
    : []
  const name = worktreeDisplayName(worktree)
  return {
    danger: [],
    into: [],
    key: `worktree-${worktree.path}`,
    label: "This worktree",
    own: [
      changes > 0 && (
        <Item key="changes" onSelect={() => menus.openWorktreeDiff(worktree)}>
          <FileDiff />
          {`Show ${changes} uncommitted change${changes === 1 ? "" : "s"}`}
        </Item>
      ),
      <Sub key="compare">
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
      </Sub>,
      <Item key="stage" onSelect={() => menus.openWorkingTree(worktree)}>
        <FilePen />
        Stage and commit
      </Item>,
      ...stash,
      !worktree.isCurrent && (
        <Item key="graph" onSelect={() => menus.openWorktreeGraph(worktree)}>
          <GitGraph />
          Open Graph
        </Item>
      ),
      <Sub key="open">
        <SubTrigger>
          <ExternalLink />
          Open in
        </SubTrigger>
        <SubContent>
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
      </Sub>,
      <Item key="path" onSelect={() => menus.copyText(worktree.path)}>
        <Copy />
        Copy path
      </Item>,
    ].filter(Boolean),
    title: objectTitle(
      components,
      { kind: "worktree", name },
      worktreeDescription(worktree).split("\n"),
    ),
    // A worktree submenu sits under its branch, so its folder tells it apart where the branch would not.
    trigger: { kind: "worktree" as const, name: worktreeName(worktree.path) },
  }
}

function refMenu(
  menus: ChipMenuContext,
  ref: DisplayRef,
  sha: string,
  components: RefMenuComponents,
  inSheet: boolean,
) {
  const { Item, Sub, SubContent, SubTrigger } = components
  const entries = operations(menus, refSelection(ref, sha))
  const selected =
    menus.selectedRef !== null &&
    sameRef(menus.selectedRef.ref, ref) &&
    menus.selectedRef.sha === sha
  const stackParent =
    ref.kind === "branch" ? menus.stackParent(refName(ref), sha) : null
  const name = refName(ref)
  const { danger, into, own } = splitOperations(
    menus,
    components,
    entries,
    stackParent,
  )
  const menu = {
    danger,
    into,
    key: `ref-${ref.kind}-${ref.label}`,
    label: `This ${REF_LABELS[ref.kind].toLowerCase()}`,
    own: [
      !inSheet && (
        <Item key="select" onSelect={() => menus.selectRef(ref, sha)}>
          <MousePointerClick />
          {selected ? "Clear selection" : "Select"}
        </Item>
      ),
      <Sub key="compare">
        <SubTrigger>
          <GitCompareArrows />
          Compare with
        </SubTrigger>
        <SubContent>
          <ComparePicker
            branch={ref.kind === "branch" ? name : null}
            components={components}
            exclude={refRevision(ref)}
            menus={menus}
            onPick={(revision) => menus.openRefDiff(ref, revision)}
            sha={sha}
            upstream={ref.sync?.isGone ? null : (ref.sync?.upstream ?? null)}
          />
        </SubContent>
      </Sub>,
      ...ref.pullRequests.map((pullRequest) => (
        <Item
          key={pullRequest.url}
          onSelect={() => menus.openPullRequest(pullRequest.url)}
        >
          {pullRequestIcon(pullRequest.state)}
          {`Open pull request ${ref.pullRequests.length > 1 ? pullRequest.repository : ""}#${pullRequest.number}`}
        </Item>
      )),
      ...own,
      <Item key="copy" onSelect={() => menus.copyText(name)}>
        <Copy />
        Copy name
      </Item>,
    ].filter(Boolean),
    title: objectTitle(components, { kind: ref.kind, name }, [
      syncDescription(ref) ?? REF_LABELS[ref.kind],
      ...ref.worktrees.map((worktree) => `in ${worktree.name}`),
      stackParent && `stacked on ${stackParent}`,
    ]),
  }
  return { ids: entries.map(({ operation }) => operation.id), menu }
}

function commitMenu(
  menus: ChipMenuContext,
  target: CommitSelection,
  components: RefMenuComponents,
  {
    exclude = [],
    inSheet = false,
    select = [],
  }: { exclude?: string[]; inSheet?: boolean; select?: ReactNode[] } = {},
) {
  const { Item } = components
  const single = target.commits.length === 1
  const { danger, into, own } = splitOperations(
    menus,
    components,
    operations(menus, target).filter(
      ({ operation }) => !exclude.includes(operation.id),
    ),
  )
  const name: Label =
    single ?
      { kind: "commit", name: target.tip.hash.slice(0, 8) }
    : `${target.commits.length} commits`
  return {
    danger,
    into,
    key: "commit",
    label: single ? "This commit" : `These ${target.commits.length} commits`,
    own: [
      ...select,
      !inSheet && (
        <Item
          key="diff"
          onSelect={() =>
            single ?
              menus.openCommitDiff(target.tip)
            : menus.openRangeDiff(target)
          }
        >
          <FileDiff />
          {single ? "Show diff" : "Show combined diff"}
        </Item>
      ),
      ...own,
      <Fragment key="copy">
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
      </Fragment>,
    ].filter(Boolean),
    title: objectTitle(components, name, [
      single && (target.tip.subject || "(no subject)"),
    ]),
    trigger: name,
  }
}

function stashMenu(
  menus: ChipMenuContext,
  entry: StashEntry,
  components: RefMenuComponents,
) {
  const { Item } = components
  const { danger, into, own } = splitOperations(
    menus,
    components,
    operations(menus, { kind: "stash", entry }),
  )
  return {
    danger,
    into: [],
    key: `stash-${entry.sha}`,
    label: "This stash",
    own: [
      <Item key="show" onSelect={() => menus.openStashDiff(entry)}>
        <FileDiff />
        Show stashed changes
      </Item>,
      ...own,
      ...into,
    ],
    title: objectTitle(components, { kind: "stash", name: entry.name }, [
      entry.message,
    ]),
  }
}

// Inside a row's menu the row already covers the commit, so the chip's submenu leaves it out.
export function chipMenuSections(
  menus: ChipMenuContext,
  chip: RowChip,
  sha: string,
  components: RefMenuComponents,
  includeCommit: boolean,
  focusedPath: string | null = null,
) {
  const { Item } = components
  if (chip.kind === "stash") {
    return renderMenu(components, stashMenu(menus, chip.entry, components))
  }
  const ref = chip.kind === "worktree" ? null : chip.ref
  const worktrees =
    chip.kind === "worktree" ? [chip.worktree] : chip.ref.worktrees
  const focusedWorktree =
    menus.worktrees.find((worktree) => worktree.path === focusedPath) ?? null
  const refPart = ref && refMenu(menus, ref, sha, components, false)
  const commit = includeCommit ? menus.commitTarget(sha) : null
  const selectionTarget = ref ? refSelection(ref, sha) : commit
  const selection =
    selectionTarget && selectionGroup(menus, selectionTarget, components)
  // Nothing is merged or rebased onto a worktree, so a worktree's menu leaves the selection to what it acts on.
  const leadsWithWorktree = !ref || focusedWorktree !== null
  const nested = [
    focusedWorktree &&
      ref &&
      refPart &&
      submenu(
        components,
        {
          ...refPart.menu,
          trigger: { kind: ref.kind, name: refName(ref) },
        },
        selection,
      ),
    ...(ref ? worktrees : [])
      .filter((worktree) => worktree.path !== focusedWorktree?.path)
      .map((worktree) =>
        submenu(components, worktreeMenu(menus, worktree, components)),
      ),
    commit &&
      submenu(
        components,
        commitMenu(menus, commit, components, {
          exclude: refPart?.ids,
          select: [
            <Item key="select" onSelect={() => menus.selectCommit(commit.tip)}>
              <MousePointerClick />
              Select
            </Item>,
          ],
        }),
        ref ? null : selection,
      ),
  ].filter(Boolean)
  return renderMenu(
    components,
    (!focusedWorktree && refPart?.menu) ||
      worktreeMenu(menus, focusedWorktree ?? worktrees[0], components),
    { nested, selection: leadsWithWorktree ? null : selection },
  )
}

export function chipMenuEntry(
  menus: ChipMenuContext,
  chip: RowChip,
  sha: string,
  components: RefMenuComponents,
) {
  const { Sub, SubContent, SubTrigger } = components
  return (
    <Sub key={chipKey(chip)}>
      <ChipMenuTrigger chip={chip} SubTrigger={SubTrigger} />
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
  select: ReactNode[],
) {
  const clickedCommit =
    commitTarget.commits.length > 1 ? menus.commitTarget(sha) : null
  const nested = chips.map((chip) =>
    chipMenuEntry(menus, chip, sha, components),
  )
  if (clickedCommit) {
    nested.unshift(
      submenu(components, commitMenu(menus, clickedCommit, components)),
    )
  }
  return renderMenu(
    components,
    commitMenu(menus, commitTarget, components, { select }),
    {
      nested,
      selection: selectionGroup(menus, commitTarget, components),
    },
  )
}

// The sheet header already offers the diff.
export function selectionSections(
  menus: ChipMenuContext,
  selection: Selection,
  components: RefMenuComponents,
) {
  const { Separator } = components
  if (selection.kind === "commits") {
    return renderMenu(
      components,
      commitMenu(menus, selection, components, { inSheet: true }),
    )
  }
  const refPart = refMenu(menus, selection.ref, selection.sha, components, true)
  const commit = menus.commitTarget(selection.sha)
  const objects = [
    ...selection.ref.worktrees.map((worktree) =>
      worktreeMenu(menus, worktree, components),
    ),
    refPart.menu,
    commit &&
      commitMenu(menus, commit, components, {
        exclude: refPart.ids,
        inSheet: true,
      }),
  ].filter((menu) => menu !== null)
  return objects.map((menu, index) => (
    <Fragment key={menu.key}>
      {index > 0 && <Separator />}
      {renderMenu(components, menu)}
    </Fragment>
  ))
}
