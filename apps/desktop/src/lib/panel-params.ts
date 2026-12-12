import { dependsOnWorktree } from "../features/diff/diff-title"

export type RepositoryPanelParams = {
  name: string
  path: string
}

export type DiffPanelUserPreferences = {
  excludedFileTypes?: string[]
  fileTreeOpen?: boolean
  hideUnchangedRenames?: boolean
  hideViewed?: boolean
  ignoreWhitespace?: boolean
  mode?: "split" | "unified"
  wrap?: boolean
}

export type DiffPanelParams = RepositoryPanelParams & {
  baseRef: string
  baseLabel?: string
  headRef: string
  headLabel?: string
  mergeBase?: boolean
  selectedFilePath?: string | null
  userPreferences?: DiffPanelUserPreferences
}

export type GraphPanelUserPreferences = {
  collapseUnmarked?: boolean
  columnWidths?: Record<string, number>
  detailsExpanded?: boolean
}

export type GraphPanelParams = RepositoryPanelParams & {
  selectedCommitHashes?: string[]
  userPreferences?: GraphPanelUserPreferences
}

export type WorkingTreePanelUserPreferences = {
  fileTreeOpen?: boolean
  mode?: "split" | "unified"
  wrap?: boolean
}

export type WorkingTreePanelParams = RepositoryPanelParams & {
  message?: string
  amend?: boolean
  amendHeadSha?: string | null
  amendBranch?: string | null
  amendHeadMessage?: string | null
  selectedFilePath?: string | null
  userPreferences?: WorkingTreePanelUserPreferences
}

export function newTabParams(
  repository: RepositoryPanelParams,
  activeTab: RepositoryPanelParams | DiffPanelParams | undefined,
) {
  if (
    !activeTab ||
    ("baseRef" in activeTab &&
      !dependsOnWorktree({ base: activeTab.baseRef, head: activeTab.headRef }))
  ) {
    return repository
  }
  return { ...repository, path: activeTab.path }
}
