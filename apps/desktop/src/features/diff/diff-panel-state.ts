import type {
  DiffPanelParams,
  DiffPanelUserPreferences,
  RepositoryPanelParams,
} from "@/lib/panel-params"
import { WORKTREE_REF } from "@/lib/repository-constants"
import type { SelectedRefs } from "./diff-title"
import { worktreeRefLabels } from "./reference-search"

export const NARROW_DIFF_PANEL_WIDTH = 620
export const WIDE_DIFF_PANEL_WIDTH = 900
export const IMAGE_PREVIEW_LIMIT = 64 * 1024 * 1024

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "ico",
  "avif",
  "svg",
])

export type ChangedFile = {
  status: string
  oldPath: string | null
  newPath: string | null
  oldOid: string | null
  newOid: string | null
  additions: number
  deletions: number
  isBinary: boolean
  splitRows: number
  unifiedRows: number
  hunkRows: number
}

export function fileName(file: ChangedFile) {
  return file.newPath ?? file.oldPath ?? "Unknown file"
}

export function fileKey(file: ChangedFile) {
  return `${file.status}:${file.oldPath}:${file.newPath}`
}

export function savedDiffFilePath<T extends ChangedFile>(
  files: T[],
  activeKey: string | null,
  pendingPath: string | null,
  savedPath: string | null,
  keyOf: (file: T) => string = fileKey,
) {
  if (activeKey === null || pendingPath !== null) {
    return savedPath
  }
  const index = files.findIndex((file) => keyOf(file) === activeKey)
  return index > 0 ? fileName(files[index]) : null
}

export function movedPath(file: ChangedFile) {
  const { oldPath, newPath } = file
  if (!oldPath || !newPath || oldPath === newPath) {
    return null
  }
  const shortest = Math.min(oldPath.length, newPath.length)
  let prefix = 0
  for (let i = 0; i < shortest && oldPath[i] === newPath[i]; i++) {
    if (oldPath[i] === "/") {
      prefix = i + 1
    }
  }
  let suffix = 0
  for (
    let i = 1;
    i <= shortest - prefix && oldPath.at(-i) === newPath.at(-i);
    i++
  ) {
    if (oldPath.at(-i) === "/") {
      suffix = i
    }
  }
  return {
    prefix: newPath.slice(0, prefix),
    from: oldPath.slice(prefix, oldPath.length - suffix),
    to: newPath.slice(prefix, newPath.length - suffix),
    suffix: newPath.slice(newPath.length - suffix),
  }
}

export function markLineBreaks(path: string) {
  return path.replace(/\r\n?|\n/g, "↵")
}

export function isImagePath(path: string | null) {
  const fileName = path?.split("/").pop()
  const extension = fileName?.slice(fileName.lastIndexOf(".") + 1)
  return (
    fileName !== extension &&
    fileName !== `.${extension}` &&
    IMAGE_EXTENSIONS.has(extension?.toLowerCase() ?? "")
  )
}

export function isSvgPath(path: string | null) {
  const fileName = path?.split("/").pop()
  const extension = fileName?.slice(fileName.lastIndexOf(".") + 1)
  return (
    fileName !== extension &&
    fileName !== `.${extension}` &&
    extension?.toLowerCase() === "svg"
  )
}

export function svgContent(source: string | null) {
  if (source === null) {
    return null
  }
  const size = new TextEncoder().encode(source).length
  return {
    size,
    image:
      size <= IMAGE_PREVIEW_LIMIT ?
        `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`
      : null,
    dimensions: null,
  }
}

export function formatBytes(size: number) {
  const units = ["B", "KB", "MB", "GB"]
  let value = size
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`
}

// A mark stands for the patch a file was read at, so everything the card shows belongs to it: both blobs,
// since a base moving under a branch rewrites the diff while the head blob sits still, and the status and
// source path the header names, since a rename that stops being one is not the entry that was read. A
// working tree file has no blob to be read at, which is why its mark is never written down.
export function fileIdentity(file: ChangedFile, headRef: string) {
  if (headRef === WORKTREE_REF || (!file.oldOid && !file.newOid)) {
    return ""
  }
  return JSON.stringify([file.status, file.oldPath, file.oldOid, file.newOid])
}

// Line counts can read zero for edited content, e.g. under a diff driver, so only equal blobs count.
export function isUnchangedRename(file: ChangedFile) {
  return (
    file.status === "renamed" &&
    file.oldOid !== null &&
    file.oldOid === file.newOid
  )
}

export function isViewedFile(
  file: ChangedFile,
  headRef: string,
  viewed: ReadonlyMap<string, string>,
) {
  return viewed.get(fileName(file)) === fileIdentity(file, headRef)
}

// A file that has been read is folded away, so a mark arriving after the comparison folds its file
// without a second pass over the list. A fold set by hand says what it is rather than what it differs
// from, since the mark it would be read against may not have arrived yet.
export function isFoldedFile(
  file: ChangedFile,
  headRef: string,
  viewed: ReadonlyMap<string, string>,
  folds: ReadonlyMap<string, boolean>,
  key: string,
) {
  return folds.get(key) ?? isViewedFile(file, headRef, viewed)
}

// A comparison read again still lists the files that were folded by hand, and rereading is no reason to
// open them, so their folds are carried over. A file that left the list takes its fold with it. When none
// left, the same map comes back so the cards are not laid out again.
export function carriedFolds(
  folds: ReadonlyMap<string, boolean>,
  keys: Iterable<string>,
) {
  const listed = new Set(keys)
  if ([...folds.keys()].every((key) => listed.has(key))) {
    return folds
  }
  return new Map([...folds].filter(([key]) => listed.has(key)))
}

export function carriedKeys(held: ReadonlySet<string>, keys: Iterable<string>) {
  const listed = new Set(keys)
  if ([...held].every((key) => listed.has(key))) {
    return held
  }
  return new Set([...held].filter((key) => listed.has(key)))
}

export type Comparison = {
  baseSha: string
  headSha: string
  files: ChangedFile[]
}

// The working tree has no commit to compare, so it always counts as changed. Attributes such as `-diff` can
// change a file's diff while both commits stay put, so the files are compared as well.
export function isSameComparison(shown: Comparison, next: Comparison) {
  return (
    next.headSha !== WORKTREE_REF &&
    next.baseSha === shown.baseSha &&
    next.headSha === shown.headSha &&
    JSON.stringify(next.files) === JSON.stringify(shown.files)
  )
}

export function sameMarks(
  left: ReadonlyMap<string, string>,
  right: ReadonlyMap<string, string>,
) {
  return (
    left.size === right.size &&
    [...left].every(([path, identity]) => right.get(path) === identity)
  )
}

// The counts describe the comparison, whatever the filter is showing of it, so two numbers beside each
// other never read as a contradiction.
export function changedFilesLabel(shown: number, changed: number) {
  if (shown !== changed) {
    return `${shown.toLocaleString()} of ${changed.toLocaleString()} files`
  }
  return changed === 1 ? "1 file" : `${changed.toLocaleString()} files`
}

export type DiffLayoutPreferences = Pick<
  DiffPanelUserPreferences,
  "fileTreeOpen" | "mode" | "wrap"
>

export function initialDiffLayout(
  width: number,
  preferences: DiffLayoutPreferences,
  mainWidth = width,
) {
  return {
    fileTreeOpen:
      width >= NARROW_DIFF_PANEL_WIDTH && (preferences.fileTreeOpen ?? true),
    mode:
      preferences.mode ??
      (mainWidth < WIDE_DIFF_PANEL_WIDTH ?
        ("unified" as const)
      : ("split" as const)),
    wrap: preferences.wrap ?? mainWidth < NARROW_DIFF_PANEL_WIDTH,
  }
}

export function toggledDiffFileTree<Preferences extends DiffLayoutPreferences>(
  isOpen: boolean,
  isNarrow: boolean,
  preferences: Preferences,
): { fileTreeOpen: boolean; preferences: Preferences & DiffLayoutPreferences } {
  const fileTreeOpen = !isOpen
  return {
    fileTreeOpen,
    preferences: isNarrow ? preferences : { ...preferences, fileTreeOpen },
  }
}

export function persistedDiffPanelParams(
  { name, path }: RepositoryPanelParams,
  refs: SelectedRefs,
  selectedFilePath: string | null,
  userPreferences: DiffPanelUserPreferences,
): DiffPanelParams {
  // A worktree's branch can change while the tab is closed, but its folder cannot.
  const { baseLabel, headLabel } = worktreeRefLabels(refs, {
    branch: undefined,
    path,
  })
  return {
    name,
    path,
    baseRef: refs.base,
    baseLabel,
    headRef: refs.head,
    headLabel,
    mergeBase: refs.mergeBase,
    selectedFilePath,
    userPreferences:
      Object.keys(userPreferences).length > 0 ? userPreferences : undefined,
  }
}
