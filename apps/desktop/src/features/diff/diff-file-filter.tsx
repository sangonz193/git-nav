import { ChevronDown, ChevronRight, ListFilter } from "lucide-react"
import { useMemo, useState } from "react"

import { Button } from "@workspace/shadcn/components/button"
import { Checkbox } from "@workspace/shadcn/components/checkbox"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@workspace/shadcn/components/popover"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/shadcn/components/tooltip"
import { cn } from "@workspace/shadcn/lib/utils"
import {
  CountBadge,
  FoldButtons,
  PanelHeading,
  PanelSection,
  SwitchRow,
} from "@/components/view-panel"
import {
  fileTypeOptions,
  hasExcludedBroaderType,
  hasExcludedNarrowerType,
  shownTypeOptions,
  withoutTypeAndNarrower,
} from "./diff-file-types"
import { FileStat } from "./file-stat"

export function DiffFileFilter({
  allFileTotals,
  excludedTypes,
  filteredOutCount,
  hideUnchangedRenames,
  hideViewed,
  onExcludedTypesChange,
  onHideUnchangedRenamesChange,
  onHideViewedChange,
  paths,
  presentExcludedTypes,
  unchangedRenameCount,
  viewedCount,
}: {
  allFileTotals: { count: number; additions: number; deletions: number } | null
  excludedTypes: readonly string[]
  filteredOutCount: number
  hideUnchangedRenames: boolean
  hideViewed: boolean
  onExcludedTypesChange: (types: string[]) => void
  onHideUnchangedRenamesChange: (hidden: boolean) => void
  onHideViewedChange: (hidden: boolean) => void
  paths: readonly string[]
  presentExcludedTypes: readonly string[]
  unchangedRenameCount: number
  viewedCount: number
}) {
  const options = useMemo(() => fileTypeOptions(paths), [paths])
  const excluded = useMemo(() => new Set(excludedTypes), [excludedTypes])
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const parentTypes = useMemo(
    () =>
      shownTypeOptions(options, new Set()).flatMap((option) =>
        option.hasChildren ? [option.type] : [],
      ),
    [options],
  )
  function toggleCollapsed(type: string) {
    setCollapsed((current) => {
      const next = new Set(current)
      if (!next.delete(type)) next.add(type)
      return next
    })
  }

  return (
    <Popover>
      <Tooltip>
        <PopoverTrigger asChild>
          <TooltipTrigger asChild>
            <Button
              aria-label="Filter changed files"
              className="relative"
              size="icon-sm"
              type="button"
              variant="outline"
            >
              <ListFilter />
              {filteredOutCount > 0 && <CountBadge count={filteredOutCount} />}
            </Button>
          </TooltipTrigger>
        </PopoverTrigger>
        <TooltipContent>Choose which changed files are listed</TooltipContent>
      </Tooltip>
      <PopoverContent align="start" className="gap-0 p-0">
        {allFileTotals && (
          <PanelSection>
            <div className="flex items-center gap-2 px-1.5 text-xs">
              <span className="text-muted-foreground">
                {allFileTotals.count === 1 ?
                  "1 changed file"
                : `All ${allFileTotals.count.toLocaleString()} changed files`}
              </span>
              <FileStat
                additions={allFileTotals.additions}
                deletions={allFileTotals.deletions}
              />
            </div>
          </PanelSection>
        )}
        <PanelSection>
          <PanelHeading>Status</PanelHeading>
          <SwitchRow
            checked={!hideViewed}
            detail={viewedCount > 0 ? viewedCount.toLocaleString() : undefined}
            id="diff-filter-viewed-files"
            label="Viewed files"
            onCheckedChange={(shown) => onHideViewedChange(!shown)}
          />
          <SwitchRow
            checked={!hideUnchangedRenames}
            detail={
              unchangedRenameCount > 0 ?
                unchangedRenameCount.toLocaleString()
              : undefined
            }
            id="diff-filter-unchanged-renames"
            label="Unchanged renames"
            onCheckedChange={(shown) => onHideUnchangedRenamesChange(!shown)}
          />
        </PanelSection>
        <PanelSection>
          <PanelHeading
            action={
              <div className="flex items-center gap-1">
                {presentExcludedTypes.length > 0 && (
                  <Button
                    className="h-5 px-1.5 text-xs text-muted-foreground"
                    onClick={() =>
                      onExcludedTypesChange(
                        excludedTypes.filter(
                          (type) => !presentExcludedTypes.includes(type),
                        ),
                      )
                    }
                    size="xs"
                    type="button"
                    variant="ghost"
                  >
                    Show all
                  </Button>
                )}
                {parentTypes.length > 0 && (
                  <FoldButtons
                    allCollapsed={parentTypes.every((type) =>
                      collapsed.has(type),
                    )}
                    allExpanded={parentTypes.every(
                      (type) => !collapsed.has(type),
                    )}
                    collapseHint="Collapse all extensions"
                    expandHint="Expand all extensions"
                    onCollapse={() => setCollapsed(new Set(parentTypes))}
                    onExpand={() => setCollapsed(new Set())}
                    size="icon-xs"
                  />
                )}
              </div>
            }
          >
            File extensions
          </PanelHeading>
          {options.length === 0 ?
            <p className="px-1.5 py-1 text-xs text-muted-foreground">
              No file has an extension
            </p>
          : <div className="flex flex-col">
              {shownTypeOptions(options, collapsed).map(
                ({ count, hasChildren, level, type }) => {
                  const id = `diff-filter-type-${type}`
                  const isCovered = hasExcludedBroaderType(type, excluded)
                  const isOpen = !collapsed.has(type)
                  return (
                    <div
                      className="flex h-7 shrink-0 items-center gap-1 rounded-md pr-1.5 hover:bg-muted"
                      key={type}
                      style={{ paddingLeft: 2 + level * 16 }}
                    >
                      {hasChildren ?
                        <button
                          aria-expanded={isOpen}
                          aria-label={`${isOpen ? "Collapse" : "Expand"} ${type}`}
                          className="relative z-10 flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground after:absolute after:-inset-x-1.5 after:-inset-y-1.5 hover:text-foreground"
                          onClick={() => toggleCollapsed(type)}
                          type="button"
                        >
                          {isOpen ?
                            <ChevronDown className="size-3" />
                          : <ChevronRight className="size-3" />}
                        </button>
                      : <span className="size-4 shrink-0" />}
                      <label
                        className={cn(
                          "flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2",
                          isCovered && "cursor-default opacity-50",
                        )}
                        htmlFor={id}
                      >
                        <Checkbox
                          checked={
                            isCovered || excluded.has(type) ? false
                            : (
                              hasExcludedNarrowerType(
                                type,
                                presentExcludedTypes,
                              )
                            ) ?
                              "indeterminate"
                            : true
                          }
                          disabled={isCovered}
                          id={id}
                          onCheckedChange={(checked) =>
                            onExcludedTypesChange(
                              checked === true ?
                                withoutTypeAndNarrower(
                                  excludedTypes,
                                  type,
                                  presentExcludedTypes,
                                )
                              : [...excludedTypes, type],
                            )
                          }
                        />
                        <code className="flex-1 truncate text-xs">{type}</code>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {count.toLocaleString()}
                        </span>
                      </label>
                    </div>
                  )
                },
              )}
            </div>
          }
        </PanelSection>
      </PopoverContent>
    </Popover>
  )
}
