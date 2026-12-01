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
  const target = targetForRow(index)
  return rowMenuSections(
    menus,
    target,
    chips,
    commit.hash,
    contextMenuComponents,
    [
      <ContextMenuItem key="select" onSelect={() => menus.selectCommit(commit)}>
        <GitCommitHorizontal />
        {target.commits.length > 1 ? "Select only this commit" : "Select"}
      </ContextMenuItem>,
      canSelectRange(index) && (
        <ContextMenuItem key="range" onSelect={() => selectRangeTo(commit)}>
          <GitCompareArrows />
          Select range to here
        </ContextMenuItem>
      ),
    ].filter(Boolean),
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
