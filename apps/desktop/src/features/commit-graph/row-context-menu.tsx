import { useState, type ReactNode } from "react"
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
import { MousePointerClick } from "lucide-react"
import { CONTEXT_MENU_MIN_WIDTH } from "@/lib/menu-width"

import { pressedWorktree } from "./chip-body"

import { type Commit, type CommitSelection, type RowChip } from "./commit-graph"
import type { RefMenuComponents } from "./commit-operations"
import {
  chipMenuSections,
  contextMenuComponents,
  rowMenuSections,
} from "./menu-sections"
import type { ChipMenuContext } from "./row-chips"

// Context menu content stays behind this boundary so its render cost does not grow with history depth.
export function RowContextMenuBody({
  canSelectRange,
  chips,
  commit,
  components = contextMenuComponents,
  index,
  menus,
  selectRangeTo,
  targetForRow,
}: {
  canSelectRange: (index: number) => boolean
  chips: RowChip[]
  commit: Commit
  components?: RefMenuComponents
  index: number
  menus: ChipMenuContext
  selectRangeTo: (commit: Commit) => void
  targetForRow: (index: number) => CommitSelection
}) {
  const target = targetForRow(index)
  const { Item } = components
  return rowMenuSections(
    menus,
    target,
    chips,
    commit.hash,
    components,
    [
      <Item key="select" onSelect={() => menus.selectCommit(commit)}>
        <MousePointerClick />
        {target.commits.length > 1 ? "Select only this commit" : "Select"}
      </Item>,
      canSelectRange(index) && (
        <Item key="range" onSelect={() => selectRangeTo(commit)}>
          <MousePointerClick />
          Select range to here
        </Item>
      ),
    ].filter(Boolean),
  )
}

// Building the menu looks up the chip's commit, so it waits until the menu opens.
function ChipMenuBody({
  chip,
  menus,
  sha,
  worktreePath,
}: {
  chip: RowChip
  menus: ChipMenuContext
  sha: string
  worktreePath: string | null
}) {
  return chipMenuSections(
    menus,
    chip,
    sha,
    contextMenuComponents,
    true,
    worktreePath,
  )
}

export function ChipContextMenu({
  children,
  chip,
  menus,
  sha,
  tooltip,
}: {
  children: ReactNode
  chip: RowChip
  menus: ChipMenuContext
  sha: string
  tooltip: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [worktreePath, setWorktreePath] = useState<string | null>(null)
  // A menu for a worktree that is gone would fall back to acting on the branch, even in an open picker.
  const worktreeGone =
    worktreePath !== null &&
    !menus.worktrees.some((worktree) => worktree.path === worktreePath)
  if (open && worktreeGone) {
    setOpen(false)
  }
  return (
    <ContextMenu onOpenChange={setOpen} open={open}>
      <Tooltip>
        {/* Radix context menu triggers do not stop propagation, so the row menu would open on top of this one.
            A touch hold opens the menu without a contextmenu event, so the pressed marker is read on pointerdown. */}
        <ContextMenuTrigger
          asChild
          onContextMenu={(event) => {
            event.stopPropagation()
            setWorktreePath(pressedWorktree(event.target))
          }}
          onPointerDown={(event) =>
            setWorktreePath(pressedWorktree(event.target))
          }
        >
          <TooltipTrigger asChild>{children}</TooltipTrigger>
        </ContextMenuTrigger>
        <TooltipContent>{tooltip}</TooltipContent>
      </Tooltip>
      <ContextMenuContent className={CONTEXT_MENU_MIN_WIDTH}>
        <ChipMenuBody
          chip={chip}
          menus={menus}
          sha={sha}
          worktreePath={worktreePath}
        />
      </ContextMenuContent>
    </ContextMenu>
  )
}
