import type { DockviewApi, SerializedDockview } from "dockview-react"

type GridNode = SerializedDockview["grid"]["root"]
type Group = { id: string; views: string[]; activeView?: string }

function pruneGroup(group: Group, open: Set<string>) {
  const views = group.views.filter((id) => open.has(id))
  if (!views.length) return null
  const activeView =
    group.activeView && views.includes(group.activeView) ?
      group.activeView
    : views[0]
  return { ...group, views, activeView }
}

function pruned(node: GridNode, open: Set<string>): GridNode | null {
  if (node.type === "leaf") {
    const data = pruneGroup(node.data as Group, open)
    return data && { ...node, data }
  }
  const children = (node.data as GridNode[]).flatMap(
    (child) => pruned(child, open) ?? [],
  )
  return children.length > 0 ? { ...node, data: children } : null
}

function groupsIn(node: GridNode): Group[] {
  return node.type === "leaf" ?
      [node.data as Group]
    : (node.data as GridNode[]).flatMap(groupsIn)
}

export function expandedLayout(
  saved: SerializedDockview,
  current: SerializedDockview,
  activePanel: string | undefined,
) {
  const open = new Set(Object.keys(current.panels))
  const root = pruned(saved.grid.root, open)
  const groups = root ? groupsIn(root) : []
  const floatingGroups = saved.floatingGroups?.flatMap<
    NonNullable<SerializedDockview["floatingGroups"]>[number]
  >((floating) => {
    if (floating.grid) {
      const root = pruned(floating.grid.root, open)
      if (!root) return []
      groups.push(...groupsIn(root))
      return [{ ...floating, grid: { ...floating.grid, root } }]
    }
    const data = pruneGroup(floating.data!, open)
    if (!data) return []
    groups.push(data)
    return [{ ...floating, data }]
  })
  if (!groups.length) return current
  const placed = new Set(groups.flatMap((group) => group.views))
  const target =
    groups.find((group) => group.id === saved.activeGroup) ?? groups[0]
  const positions = new Map(
    groupsIn(current.grid.root)
      .flatMap((group) => group.views)
      .map((id, index) => [id, index]),
  )
  target.views.push(...[...open].filter((id) => !placed.has(id)))
  for (const group of groups) {
    group.views.sort(
      (a, b) => (positions.get(a) ?? Infinity) - (positions.get(b) ?? Infinity),
    )
  }
  const active =
    activePanel && groups.find((group) => group.views.includes(activePanel))
  if (active) active.activeView = activePanel
  return {
    grid: {
      ...saved.grid,
      root: root ?? { ...saved.grid.root, type: "branch" as const, data: [] },
    },
    ...(floatingGroups && { floatingGroups }),
    panels: current.panels,
    activeGroup: (active || target).id,
  }
}

type CompactableApi = Pick<
  DockviewApi,
  "activeGroup" | "activePanel" | "fromJSON" | "groups" | "toJSON"
>

export function compactLayout() {
  let saved: SerializedDockview | null = null
  return {
    get active() {
      return saved !== null
    },
    compact(api: CompactableApi) {
      if (saved) return
      saved = api.toJSON()
      const grid = api.groups.filter(
        (group) => group.api.location.type === "grid",
      )
      const target =
        api.activeGroup && grid.includes(api.activeGroup) ?
          api.activeGroup
        : grid[0]
      if (!target) return
      const activePanel = api.activePanel
      for (const group of api.groups) {
        if (group === target) continue
        for (const panel of [...group.panels])
          panel.api.moveTo({ group: target })
      }
      activePanel?.api.setActive()
    },
    expand(api: CompactableApi) {
      if (!saved) return
      const layout = expandedLayout(saved, api.toJSON(), api.activePanel?.id)
      saved = null
      api.fromJSON(layout, { reuseExistingPanels: true })
    },
    snapshot(api: CompactableApi) {
      return saved ?
          expandedLayout(saved, api.toJSON(), api.activePanel?.id)
        : api.toJSON()
    },
  }
}
