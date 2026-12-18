export const WORKTREE_REF = ":worktree"
export const EMPTY_TREE_REF = ":empty-tree"
export const INDEX_REF = ":index"
export const IMAGE_PREVIEW_LIMIT = 64 * 1024 * 1024

export function autoFetchSetting(projectId: string) {
  return `sync.autoFetch:${projectId}`
}
