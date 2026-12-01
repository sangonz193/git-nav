import { ContextMenuItem } from "@workspace/shadcn/components/context-menu"
import { GitCommitHorizontal, GitCompareArrows } from "lucide-react"

import { type Commit, type CommitSelection, type RowChip } from "./commit-graph"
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
  index,
  menus,
  selectRangeTo,
  targetForRow,
}: {
  canSelectRange: (index: number) => boolean
  chips: RowChip[]
  commit: Commit
  index: number
  menus: ChipMenuContext
  selectRangeTo: (commit: Commit) => void
  targetForRow: (index: number) => CommitSelection
}) {
  return rowMenuSections(
    menus,
    targetForRow(index),
    chips,
    commit.hash,
    contextMenuComponents,
    <>
      <ContextMenuItem onSelect={() => menus.selectCommit(commit)}>
        <GitCommitHorizontal />
        Select commit
      </ContextMenuItem>
      {canSelectRange(index) && (
        <ContextMenuItem onSelect={() => selectRangeTo(commit)}>
          <GitCompareArrows />
          Select range to here
        </ContextMenuItem>
      )}
    </>,
  )
}

// Building the menu looks up the chip's commit, so it waits until the menu opens.
export function ChipMenuBody({
  chip,
  menus,
  sha,
}: {
  chip: RowChip
  menus: ChipMenuContext
  sha: string
}) {
  return chipMenuSections(menus, chip, sha, contextMenuComponents, true)
}
