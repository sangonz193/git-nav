// Enough to tell `.e2e.test.ts` apart without listing every dot in a dotted file name.
const MAX_TYPE_SEGMENTS = 3

type FileTypeOption = {
  count: number
  level: number
  type: string
}

export function fileTypes(path: string) {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase()
  const segments = name.replace(/^\.+/, "").split(".").slice(1)
  const types: string[] = []
  for (let count = 1; count <= segments.length; count++) {
    if (count > MAX_TYPE_SEGMENTS || !segments[segments.length - count]) {
      break
    }
    types.push(`.${segments.slice(-count).join(".")}`)
  }
  return types
}

export function isExcludedType(path: string, excluded: ReadonlySet<string>) {
  return excluded.size > 0 && fileTypes(path).some((type) => excluded.has(type))
}

function broaderTypes(type: string) {
  return fileTypes(type.slice(1))
}

export function hasExcludedBroaderType(
  type: string,
  excluded: ReadonlySet<string>,
) {
  return broaderTypes(type).some((broader) => excluded.has(broader))
}

export function hasExcludedNarrowerType(
  type: string,
  excluded: Iterable<string>,
) {
  for (const narrower of excluded) {
    if (broaderTypes(narrower).includes(type)) return true
  }
  return false
}

export function withoutTypeAndNarrower(
  excluded: readonly string[],
  type: string,
  present: readonly string[],
) {
  return excluded.filter(
    (excludedType) =>
      !present.includes(excludedType) ||
      (excludedType !== type && !broaderTypes(excludedType).includes(type)),
  )
}

export function excludedTypesPresent(
  paths: Iterable<string>,
  excluded: readonly string[],
) {
  const present = new Set<string>()
  for (const path of paths) {
    for (const type of fileTypes(path)) present.add(type)
  }
  return excluded.filter((type) => present.has(type))
}

export function fileTypeOptions(paths: Iterable<string>) {
  const counts = new Map<string, number>()
  for (const path of paths) {
    for (const type of fileTypes(path)) {
      counts.set(type, (counts.get(type) ?? 0) + 1)
    }
  }
  const children = new Map<string, string[]>()
  for (const type of counts.keys()) {
    const broader = broaderTypes(type)
    let parent = ""
    for (let index = broader.length - 1; index >= 0; index--) {
      if (counts.has(broader[index])) {
        parent = broader[index]
        break
      }
    }
    const siblings = children.get(parent)
    if (siblings) siblings.push(type)
    else children.set(parent, [type])
  }
  const options: FileTypeOption[] = []
  const visit = (parent: string, level: number) => {
    const types = [...(children.get(parent) ?? [])].sort(
      (left, right) =>
        counts.get(right)! - counts.get(left)! || left.localeCompare(right),
    )
    for (const type of types) {
      options.push({ count: counts.get(type)!, level, type })
      visit(type, level + 1)
    }
  }
  visit("", 0)
  return options
}

export function shownTypeOptions(
  options: readonly FileTypeOption[],
  collapsed: ReadonlySet<string>,
) {
  const shown: (FileTypeOption & { hasChildren: boolean })[] = []
  let foldedLevel = Infinity
  for (const [index, option] of options.entries()) {
    if (option.level > foldedLevel) continue
    foldedLevel = collapsed.has(option.type) ? option.level : Infinity
    shown.push({
      ...option,
      hasChildren: (options[index + 1]?.level ?? 0) > option.level,
    })
  }
  return shown
}
