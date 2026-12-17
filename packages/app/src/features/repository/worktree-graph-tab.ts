export function worktreeGraphPanelId(
  graphs: { id: string; path: string }[],
  worktree: string,
  activePanelId: string | undefined,
) {
  const onWorktree = graphs.filter((graph) => graph.path === worktree)
  return (
    onWorktree.find((graph) => graph.id === activePanelId) ?? onWorktree[0]
  )?.id
}

export function fallbackGraphParams<Params extends { path: string }>(
  repositoryParams: Params,
  openedWorktree: string | null,
) {
  return { ...repositoryParams, path: openedWorktree ?? repositoryParams.path }
}
