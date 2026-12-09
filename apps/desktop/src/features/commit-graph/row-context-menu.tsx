import { MousePointerClick } from "lucide-react"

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
