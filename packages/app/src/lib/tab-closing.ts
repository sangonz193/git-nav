export type TabCloseScope = "others" | "left" | "right" | "all"

export function tabsToClose<T extends { id: string }>(
  panels: readonly T[],
  panelId: string,
  scope: TabCloseScope,
) {
  const index = panels.findIndex((panel) => panel.id === panelId)
  switch (scope) {
    case "others":
      return panels.filter((panel) => panel.id !== panelId)
    case "left":
      return panels.slice(0, Math.max(index, 0))
    case "right":
      return index < 0 ? [] : panels.slice(index + 1)
    case "all":
      return [...panels]
  }
}

// An empty tile only holds space, so it goes, unless it is the last one and the layout would be left empty.
export function emptyGroupsToDrop<T extends { panels: readonly unknown[] }>(
  groups: readonly T[],
) {
  const empty = groups.filter((group) => group.panels.length === 0)
  return empty.length === groups.length ? empty.slice(1) : empty
}
