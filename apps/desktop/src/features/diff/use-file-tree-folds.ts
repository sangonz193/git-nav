import { useMemo, useState } from "react"

import {
  folderKeys,
  isFolded,
  type FileTreeSection,
} from "./diff-file-tree-state"

export function useFileTreeFolds(sections: FileTreeSection[]) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const folders = useMemo(() => folderKeys(sections), [sections])
  const listedFolds = [...collapsed].filter((key) => folders.has(key))
  if (listedFolds.length !== collapsed.size) {
    setCollapsed(new Set(listedFolds))
  }

  return {
    allCollapsed:
      folders.size > 0 && [...folders].every((key) => isFolded(key, collapsed)),
    allExpanded: folders.size > 0 && collapsed.size === 0,
    collapseAll: () => setCollapsed(new Set(folders)),
    collapsed,
    expandAll: () => setCollapsed(new Set()),
    hasFolders: folders.size > 0,
    toggle: (key: string) =>
      setCollapsed((current) => {
        const next = new Set(current)
        if (!next.delete(key)) {
          next.add(key)
          for (const child of next) {
            if (child.startsWith(`${key}/`)) {
              next.delete(child)
            }
          }
        }
        return next
      }),
  }
}
