import { cn } from "@workspace/shadcn/lib/utils"
import { useId } from "react"

import { chipBody, chipClassName } from "./chip-body"
import { chipDescription, chipLabel, type RowChip } from "./commit-graph"
import type { RefMenuComponents } from "./commit-operations"

export function ChipMenuTrigger({
  chip,
  SubTrigger,
}: {
  chip: RowChip
  SubTrigger: RefMenuComponents["SubTrigger"]
}) {
  const descriptionId = useId()
  const label =
    chip.kind === "stash" ?
      [chip.entry.name, chip.entry.branch, chip.entry.message]
        .filter(Boolean)
        .join(" · ")
    : chipLabel(chip)
  const description = chipDescription(chip)
  return (
    <SubTrigger
      aria-describedby={description ? descriptionId : undefined}
      aria-label={label}
      textValue={label}
    >
      <span className={cn(chipClassName(chip), "commit-ref-menu")}>
        {chipBody(chip, { inMenu: true })}
      </span>
      {description && (
        <span hidden id={descriptionId}>
          {description}
        </span>
      )}
    </SubTrigger>
  )
}
