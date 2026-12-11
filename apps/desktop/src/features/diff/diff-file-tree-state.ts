import { defaultRangeExtractor, type Range } from "@tanstack/react-virtual"
import type { ReactNode } from "react"

import type { FileTreeNode } from "./diff-files"

export type FileTreeSection = { key: string } & (
  { files: FileTreeNode[] } | { content: ReactNode; tabbable?: boolean }
)

function treeKey(section: string, node: FileTreeNode) {
  return `tree:${section}:${node.path}`
}

export function folderKeys(sections: FileTreeSection[]) {
  const keys = new Set<string>()
  function append(section: string, nodes: FileTreeNode[]) {
    for (const node of nodes) {
      if (node.file) continue
      keys.add(treeKey(section, node))
      append(section, node.children)
    }
  }
  for (const section of sections) {
    if ("files" in section) append(section.key, section.files)
  }
  return keys
}

export function isFolded(key: string, collapsed: ReadonlySet<string>) {
  let path = key
  while (!collapsed.has(path)) {
    const separator = path.lastIndexOf("/")
    if (separator === -1) return false
    path = path.slice(0, separator)
  }
  return true
}

export function visibleFileTreeRows(
  sections: FileTreeSection[],
  collapsed: ReadonlySet<string>,
) {
  const rows: (
    | { key: string; node: FileTreeNode; level: number }
    | { key: string; content: ReactNode; tabbable?: boolean }
  )[] = []
  function append(section: string, nodes: FileTreeNode[], level: number) {
    for (const node of nodes) {
      const key = treeKey(section, node)
      rows.push({ key, node, level })
      if (!node.file && !collapsed.has(key)) {
        append(section, node.children, level + 1)
      }
    }
  }
  for (const section of sections) {
    if ("files" in section) {
      append(section.key, section.files, 0)
    } else {
      rows.push({ ...section, key: `content:${section.key}` })
    }
  }
  return rows
}

export function fileTreeRange(
  range: Range,
  tabStops: number[],
  focusedIndex: number,
) {
  const indexes = new Set(defaultRangeExtractor(range))
  // Keep the next native Tab destinations mounted even when focus is outside the scroll window.
  const focused = tabStops.indexOf(focusedIndex)
  const positions =
    focused < 0 ?
      [0, tabStops.length - 1]
    : [0, focused - 1, focused, focused + 1, tabStops.length - 1]
  for (const position of positions) {
    if (position >= 0 && position < tabStops.length) {
      indexes.add(tabStops[position])
    }
  }
  return [...indexes].sort((a, b) => a - b)
}
