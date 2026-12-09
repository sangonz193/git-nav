# Frontend data fetching

- Route component calls to `invoke` through React Query. Use `useQuery` for reads and `useMutation` for actions. Read loading, pending and error states from React Query rather than copying them into component state.
- Export `queryOptions(...)` next to the query when its key is reused. Keep single-use queries inline.
- Pass the options object to `invalidateQueries`. Use `.queryKey` for APIs that take a bare key, such as `setQueryData` and `getQueryData`.
- Exception: code where request ordering or timing matters calls `invoke` directly. Keep it there (paths under `apps/desktop/src`):
  - layout restore (`project_layout`, `resolve_revision`, `project_by_id`) and the page-hide keepalive save in `features/repository/repository-view.tsx`
  - commit graph streaming and polling in `features/commit-graph/use-graph-data.ts` and `use-repository-sync.ts`
  - `features/commit-graph/worktree-status-cache.ts`
  - queued conflict predictions in `features/commit-graph/ref-picker.tsx`
  - the commit operation dialog in `features/commit-graph/commit-operation-menu.tsx`
  - `features/diff/diff-panel.tsx`
  - `features/working-tree/working-tree-panel.tsx`
  - serialized writes in `createSettingsStore` (`lib/settings.ts`)
  - the settings and autostart reads in the network sharing settings dialog (`features/sharing/sharing-controls.tsx`), which reload on every sharing state change
