import { Hinted } from "@/components/hinted"
import { SearchMenu } from "@/components/search-menu"
import {
  FoldButtons,
  LabeledRow,
  PanelHeading,
  PanelSection,
  Segmented,
  SwitchRow,
} from "@/components/view-panel"
import { isDesktop } from "@/lib/ipc"
import { Button } from "@workspace/shadcn/components/button"
import type { CSSProperties } from "react"
import { ButtonGroup } from "@workspace/shadcn/components/button-group"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/shadcn/components/dropdown-menu"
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
  AppWindow,
  Archive,
  Broom,
  ChevronDown,
  FastForward,
  ListFilter,
  RefreshCw,
  Search,
  SlidersHorizontal,
} from "lucide-react"

import {
  worktreeDisplayName,
  worktreeName,
} from "../working-tree/working-tree-state"
import {
  PULL_REQUEST_STATE_LABELS,
  relativeDate,
  stashChips,
  type PullRequestState,
  type RowWorktree,
  type StashEntry,
} from "./commit-graph"
import {
  activeFilterCount,
  CHIP_KIND_LABELS,
  CHIP_KINDS,
  DEFAULT_BRANCH_FILTERS,
  describeBranchFilters,
  PULL_REQUEST_FILTERS,
  PULL_REQUEST_STATES,
  UPSTREAM_FILTERS,
  type BranchFilters,
  type SearchHit,
  type ViewConfig,
  type ViewConfigChange,
} from "./commit-graph-view"
import { applicableOperations, CHIP_ICONS } from "./commit-operations"
import {
  chipMenuEntry,
  dropdownMenuComponents,
  operationItems,
} from "./menu-sections"
import type { ChipMenuContext } from "./row-chips"
import { RepositoryDefaultBranch } from "./repository-default-branch"
import type { useBranchCleanup } from "./use-branch-cleanup"
import type { useBranchFastForward } from "./use-branch-fast-forward"
import type { SyncStatus } from "./repository-sync"
import { BROWSER_GRAPH_WINDOW_SIZE } from "./use-graph-data"
import type { useGraphSearch } from "./use-graph-search"

function worktreeDetail(worktree: RowWorktree) {
  const changes = worktree.changedFiles + worktree.untrackedFiles
  return [
    worktree.branch ? worktreeName(worktree.path) : "Detached",
    changes > 0 && `${changes.toLocaleString()} uncommitted`,
  ]
    .filter(Boolean)
    .join(" · ")
}

function WorktreeSelector({
  onSelect,
  path,
  worktrees,
}: {
  onSelect: (path: string) => void
  path: string
  worktrees: RowWorktree[]
}) {
  const current = worktrees.find((worktree) => worktree.path === path)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          className="max-w-60 min-w-0 shrink justify-between"
          size="sm"
          type="button"
          variant="outline"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <AppWindow className="shrink-0 text-muted-foreground" />
            <span className="truncate">
              {current ? worktreeDisplayName(current) : worktreeName(path)}
            </span>
            {current && (
              <span className="truncate text-xs text-muted-foreground">
                {current.branch ? worktreeName(path) : "Detached"}
              </span>
            )}
          </span>
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel>Worktrees</DropdownMenuLabel>
        {worktrees.map((worktree) => (
          <DropdownMenuItem
            className={cn(worktree.path === path && "bg-muted")}
            key={worktree.path}
            onSelect={() => onSelect(worktree.path)}
          >
            <AppWindow />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{worktreeDisplayName(worktree)}</span>
              <span className="truncate text-xs text-muted-foreground">
                {worktreeDetail(worktree)}
              </span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// Counts arrive after the toolbar is laid out, so they sit over the button's corner instead of widening it.
function CountBadge({ count }: { count: number }) {
  return (
    <span className="pointer-events-none absolute -top-1 -right-1 min-w-4 rounded-full border bg-muted px-1 text-center text-[0.625rem] leading-3.5 font-medium text-muted-foreground tabular-nums">
      {count}
    </span>
  )
}

export function GraphToolbar({
  cleanup,
  collapseUnmarked,
  config,
  hasRevealedRuns,
  fastForward,
  fetch,
  filters,
  graphOffset,
  hasOlderCommits,
  isFetching,
  isGraphWindowLoading,
  menus,
  onActivateSearchHit,
  onCollapseUnmarked,
  onDefaultBranchSaved,
  onSelectWorktree,
  pullRequestCount,
  refreshGraph,
  search,
  setAutoFetch,
  showGraphWindow,
  stashes,
  syncStatus,
  updateConfig,
  updateFilters,
  worktreePath,
  worktrees,
}: {
  cleanup: ReturnType<typeof useBranchCleanup>
  collapseUnmarked: boolean
  config: ViewConfig
  hasRevealedRuns: boolean
  fastForward: ReturnType<typeof useBranchFastForward>
  fetch: () => void
  filters: BranchFilters
  graphOffset: number
  hasOlderCommits: boolean
  isFetching: boolean
  isGraphWindowLoading: boolean
  menus: ChipMenuContext
  onActivateSearchHit: (hit: SearchHit) => void
  onCollapseUnmarked: (collapse: boolean) => void
  onDefaultBranchSaved: () => Promise<void>
  onSelectWorktree: (path: string) => void
  pullRequestCount: number
  refreshGraph: () => void
  search: ReturnType<typeof useGraphSearch>
  setAutoFetch: (enabled: boolean) => void
  showGraphWindow: (offset: number) => void
  stashes: StashEntry[]
  syncStatus: SyncStatus | null
  updateConfig: (change: ViewConfigChange) => void
  updateFilters: (change: Partial<BranchFilters>) => void
  worktreePath: string
  worktrees: RowWorktree[]
}) {
  const filterCount = activeFilterCount(filters)
  const stashOperations =
    menus.repository ?
      applicableOperations(menus.repository, null, { kind: "worktree" })
    : []
  return (
    <div className="commit-graph-toolbar flex items-center justify-between gap-1 border-b px-2 py-2">
      <div className="flex min-w-[calc(--spacing(24)+2px)] items-center gap-1">
        <Popover
          onOpenChange={(open) =>
            open ? search.open() : search.setIsOpen(false)
          }
          open={search.isOpen}
        >
          <Tooltip>
            <PopoverTrigger asChild>
              <TooltipTrigger asChild>
                <Button
                  aria-label="Search the graph"
                  size="icon-sm"
                  type="button"
                  variant="outline"
                >
                  <Search />
                </Button>
              </TooltipTrigger>
            </PopoverTrigger>
            <TooltipContent>Find a branch, tag or commit</TooltipContent>
          </Tooltip>
          <PopoverContent
            align="start"
            className="w-80 p-0"
            onOpenAutoFocus={(event) => event.preventDefault()}
          >
            <SearchMenu
              activeIndex={search.hitIndex}
              inputLabel="Search refs and commits"
              inputRef={search.field}
              items={search.menuItems}
              onActiveIndexChange={search.setHitIndex}
              onClose={() => search.setIsOpen(false)}
              onHighlight={(index) => {
                search.setHitIndex(index)
                onActivateSearchHit(search.hits[index])
              }}
              onQueryChange={search.setInput}
              onSelect={(index, source) => {
                search.setHitIndex(index)
                onActivateSearchHit(search.hits[index])
                if (source === "enter") {
                  search.setIsOpen(false)
                }
              }}
              placeholder="Branch, tag or commit"
              query={search.input}
            />
          </PopoverContent>
        </Popover>
        <WorktreeSelector
          onSelect={onSelectWorktree}
          path={worktreePath}
          worktrees={worktrees}
        />
      </div>
      <div className="flex items-center gap-1">
        <FoldButtons
          allCollapsed={collapseUnmarked && !hasRevealedRuns}
          allExpanded={!collapseUnmarked}
          collapseHint="Collapse commits nothing points at"
          expandHint="Show every commit"
          onCollapse={() => onCollapseUnmarked(true)}
          onExpand={() => onCollapseUnmarked(false)}
        />
        <Popover>
          <Tooltip>
            <PopoverTrigger asChild>
              <TooltipTrigger asChild>
                <Button
                  className="relative"
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <SlidersHorizontal />
                  View
                  {filterCount > 0 && <CountBadge count={filterCount} />}
                </Button>
              </TooltipTrigger>
            </PopoverTrigger>
            <TooltipContent>Choose what the graph shows</TooltipContent>
          </Tooltip>
          <PopoverContent align="end" className="w-72 p-0">
            {menus.repository && (
              <RepositoryDefaultBranch
                defaultBranch={menus.repository.defaultBranch}
                onSaved={onDefaultBranchSaved}
                override={menus.repository.defaultBranchOverride}
                repoPath={menus.repoPath}
              />
            )}
            <ViewPanel
              config={config}
              filters={filters}
              pullRequestCount={pullRequestCount}
              updateConfig={updateConfig}
              updateFilters={updateFilters}
            />
          </PopoverContent>
        </Popover>
        {!isDesktop && graphOffset > 0 && (
          <Hinted hint="Show newer commits">
            <Button
              disabled={isGraphWindowLoading}
              onClick={() =>
                showGraphWindow(
                  Math.max(0, graphOffset - BROWSER_GRAPH_WINDOW_SIZE),
                )
              }
              size="sm"
              type="button"
              variant="outline"
            >
              Newer
            </Button>
          </Hinted>
        )}
        {!isDesktop && hasOlderCommits && (
          <Hinted hint="Show older commits">
            <Button
              disabled={isGraphWindowLoading}
              onClick={() =>
                showGraphWindow(graphOffset + BROWSER_GRAPH_WINDOW_SIZE)
              }
              size="sm"
              type="button"
              variant="outline"
            >
              Older
            </Button>
          </Hinted>
        )}
        <DropdownMenu>
          <Tooltip>
            <DropdownMenuTrigger asChild>
              <TooltipTrigger asChild>
                <Button
                  className="relative"
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <Archive />
                  Stash
                  {stashes.length > 0 && <CountBadge count={stashes.length} />}
                </Button>
              </TooltipTrigger>
            </DropdownMenuTrigger>
            <TooltipContent>Stashed changes</TooltipContent>
          </Tooltip>
          {/* Stashes listed here are not tied to a graph lane. */}
          <DropdownMenuContent
            align="end"
            style={
              {
                "--commit-ref-color": "var(--muted-foreground)",
              } as CSSProperties
            }
          >
            {operationItems(
              dropdownMenuComponents,
              stashOperations,
              menus.setRequest,
            )}
            {stashOperations.length > 0 && stashes.length > 0 && (
              <DropdownMenuSeparator />
            )}
            {stashChips(stashes).map((chip) =>
              chipMenuEntry(
                menus,
                chip,
                chip.entry.sha,
                dropdownMenuComponents,
              ),
            )}
            {stashes.length === 0 && !menus.repository?.isDirty && (
              <DropdownMenuItem disabled>Nothing is stashed</DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        <Hinted
          hint={
            cleanup.candidateCount > 0 ?
              `${cleanup.candidateCount} branch${cleanup.candidateCount === 1 ? "" : "es"} can be cleaned`
            : cleanup.isPreviewPending ?
              "Checking for branches to clean…"
            : "Clean merged branches"
          }
        >
          <Button
            aria-label="Clean merged branches"
            disabled={isFetching || cleanup.isPending}
            className="relative"
            onClick={() => cleanup.setIsConfirmationOpen(true)}
            size="icon-sm"
            type="button"
            variant="outline"
          >
            <Broom
              className={cn(
                (cleanup.isPending || cleanup.isPreviewPending) &&
                  "animate-pulse",
              )}
            />
            {cleanup.candidateCount > 0 && (
              <CountBadge count={cleanup.candidateCount} />
            )}
          </Button>
        </Hinted>
        <Hinted
          hint={
            fastForward.candidateCount > 0 ?
              `${fastForward.candidateCount} branch${fastForward.candidateCount === 1 ? "" : "es"} can be fast-forwarded`
            : fastForward.isPreviewPending ?
              "Checking for branches to fast-forward…"
            : "Fast-forward branches to the default branch"
          }
        >
          <Button
            aria-label="Fast-forward branches to the default branch"
            disabled={isFetching || fastForward.isPending}
            className="relative"
            onClick={() => fastForward.setIsConfirmationOpen(true)}
            size="icon-sm"
            type="button"
            variant="outline"
          >
            <FastForward
              className={cn(
                (fastForward.isPending || fastForward.isPreviewPending) &&
                  "animate-pulse",
              )}
            />
            {fastForward.candidateCount > 0 && (
              <CountBadge count={fastForward.candidateCount} />
            )}
          </Button>
        </Hinted>
        <ButtonGroup>
          <Hinted hint="Refresh graph">
            <Button
              aria-label="Refresh graph"
              disabled={isFetching || cleanup.isPending}
              onClick={() => refreshGraph()}
              size="icon-sm"
              type="button"
              variant="outline"
            >
              <RefreshCw className={cn(isFetching && "animate-spin")} />
            </Button>
          </Hinted>
          <DropdownMenu>
            <Tooltip>
              <DropdownMenuTrigger asChild>
                <TooltipTrigger asChild>
                  <Button
                    aria-label="Fetch options"
                    className="w-6"
                    disabled={isFetching || cleanup.isPending}
                    size="icon-sm"
                    type="button"
                    variant="outline"
                  >
                    <ChevronDown />
                  </Button>
                </TooltipTrigger>
              </DropdownMenuTrigger>
              <TooltipContent>Fetch options</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={isFetching} onSelect={() => fetch()}>
                <RefreshCw />
                Fetch remotes
              </DropdownMenuItem>
              <DropdownMenuCheckboxItem
                checked={syncStatus?.autoFetch ?? true}
                disabled={syncStatus === null}
                onCheckedChange={(checked) => setAutoFetch(checked === true)}
                onSelect={(event) => event.preventDefault()}
              >
                Fetch automatically
              </DropdownMenuCheckboxItem>
              {syncStatus && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="font-normal text-muted-foreground">
                    {describeSync(syncStatus)}
                  </DropdownMenuLabel>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </ButtonGroup>
      </div>
    </div>
  )
}

function describeSync(status: SyncStatus) {
  const lines = [
    status.fetch.isRunning ? "Fetching…"
    : status.fetch.succeededAt !== null ?
      `Fetched ${relativeDate(new Date(status.fetch.succeededAt).toISOString())}`
    : "Not fetched yet",
  ]
  for (const error of [status.fetch.error, status.pullRequests.error]) {
    if (error && !lines.includes(error)) {
      lines.push(error)
    }
  }
  return lines.map((line, index) => (
    <span className="block max-w-72 truncate" key={index}>
      {line}
    </span>
  ))
}

function ViewPanel({
  config,
  filters,
  pullRequestCount,
  updateConfig,
  updateFilters,
}: {
  config: ViewConfig
  filters: BranchFilters
  pullRequestCount: number
  updateConfig: (change: ViewConfigChange) => void
  updateFilters: (change: Partial<BranchFilters>) => void
}) {
  const hasPullRequests = pullRequestCount > 0
  return (
    <div className="flex flex-col">
      <PanelSection>
        <PanelHeading>Show</PanelHeading>
        {CHIP_KINDS.map((kind) => (
          <SwitchRow
            checked={config.chipKinds[kind]}
            icon={CHIP_ICONS[kind]}
            id={`graph-view-${kind}`}
            key={kind}
            label={CHIP_KIND_LABELS[kind]}
            onCheckedChange={(checked) =>
              updateConfig({ chipKinds: { [kind]: checked } })
            }
          />
        ))}
      </PanelSection>
      <PanelSection>
        <PanelHeading
          action={
            activeFilterCount(filters) > 0 && (
              <Button
                className="h-5 px-1.5 text-xs text-muted-foreground"
                onClick={() => updateFilters(DEFAULT_BRANCH_FILTERS)}
                size="xs"
                type="button"
                variant="ghost"
              >
                Reset
              </Button>
            )
          }
        >
          Branches
        </PanelHeading>
        <LabeledRow label="Upstream">
          <Segmented
            onChange={(upstream) => updateFilters({ upstream })}
            options={UPSTREAM_FILTERS}
            value={filters.upstream}
          />
        </LabeledRow>
        <LabeledRow
          hint={
            hasPullRequests ? null : (
              "No pull requests were found for this repository"
            )
          }
          label="Pull request"
        >
          <Segmented
            disabled={!hasPullRequests}
            onChange={(pullRequest) => updateFilters({ pullRequest })}
            options={PULL_REQUEST_FILTERS}
            value={filters.pullRequest}
          />
        </LabeledRow>
        {filters.pullRequest === "linked" && (
          <div className="flex flex-wrap justify-end gap-1 px-1.5">
            {PULL_REQUEST_STATES.map((state) => (
              <PullRequestStateChip
                checked={filters.pullRequestStates[state]}
                key={state}
                onCheckedChange={(checked) =>
                  updateFilters({
                    pullRequestStates: {
                      ...filters.pullRequestStates,
                      [state]: checked,
                    },
                  })
                }
                state={state}
              />
            ))}
          </div>
        )}
      </PanelSection>
    </div>
  )
}

function PullRequestStateChip({
  checked,
  onCheckedChange,
  state,
}: {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  state: PullRequestState
}) {
  return (
    <Button
      aria-pressed={checked}
      className={cn(!checked && "text-muted-foreground")}
      onClick={() => onCheckedChange(!checked)}
      size="xs"
      type="button"
      variant="outline"
    >
      {PULL_REQUEST_STATE_LABELS[state]}
    </Button>
  )
}

// A narrowed graph can pass for a small repository, so the filter is named where the rows would have been.
export function GraphFilterStrip({
  filters,
  onReset,
}: {
  filters: BranchFilters
  onReset: () => void
}) {
  if (activeFilterCount(filters) === 0) {
    return null
  }
  return (
    <div
      className="flex h-7 shrink-0 items-center gap-2 border-b bg-muted/40 px-3 text-xs text-muted-foreground"
      role="status"
    >
      <ListFilter className="size-3.5" />
      <span className="min-w-0 truncate">
        {`Showing branches: ${describeBranchFilters(filters)}`}
      </span>
      <Button
        className="h-5 px-1.5 text-xs"
        onClick={onReset}
        size="xs"
        type="button"
        variant="ghost"
      >
        Clear
      </Button>
    </div>
  )
}
