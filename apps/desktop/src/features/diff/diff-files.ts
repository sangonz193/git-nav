import {
  DEFAULT_COLLAPSED_CONTEXT_THRESHOLD,
  DEFAULT_VIRTUAL_FILE_METRICS,
  parseDiffFromFile,
  processFile,
  type DiffHunksRenderer,
  type FileDiff as PierreFileDiff,
  type FileDiffMetadata,
} from "@pierre/diffs"
import { useCallback, useRef, useState } from "react"

import { imageUrl } from "@/lib/ipc"
import {
  fileName,
  isImagePath,
  isSvgPath,
  type ChangedFile,
} from "./diff-panel-state"

const MAX_CONCURRENT_DIFF_LOADS = 4
const LARGE_DIFF_LINES = 1200
const COLLAPSED_BODY_HEIGHT = 40
const IMAGE_BODY_HEIGHT = 386
const { lineHeight: VIEW_LINE_HEIGHT, spacing: VIEW_SPACING } =
  DEFAULT_VIRTUAL_FILE_METRICS
const VIEW_SEPARATOR_HEIGHT = 32

export type BinaryContent = {
  size: number
  image: string | null
  dimensions: string | null
}

type ServedBinary = {
  size: number
  imageToken: string | null
  width: number | null
  height: number | null
}

export type FileDiff = {
  oldFileName: string | null
  newFileName: string | null
  oldContent: string | null
  newContent: string | null
  isBinary: boolean
  oldBinary: ServedBinary | null
  newBinary: ServedBinary | null
}

function binaryContent(served: ServedBinary | null): BinaryContent | null {
  return (
    served && {
      size: served.size,
      image: served.imageToken === null ? null : imageUrl(served.imageToken),
      dimensions:
        served.width === null || served.height === null ?
          null
        : `${served.width}×${served.height}`,
    }
  )
}

export type DiffData = {
  oldFile: { fileName: string | null; content: string | null }
  newFile: { fileName: string | null; content: string | null }
  ignoreWhitespace: boolean
  stripTrailingCr: boolean
}

function sameDiff(left: DiffEntry, right: DiffEntry) {
  return (
    left.state === "loaded" &&
    right.state === "loaded" &&
    left.data.oldFile.fileName === right.data.oldFile.fileName &&
    left.data.oldFile.content === right.data.oldFile.content &&
    left.data.newFile.fileName === right.data.newFile.fileName &&
    left.data.newFile.content === right.data.newFile.content &&
    left.data.ignoreWhitespace === right.data.ignoreWhitespace &&
    left.data.stripTrailingCr === right.data.stripTrailingCr
  )
}

export type DiffEntry =
  | { state: "loaded"; data: DiffData }
  | {
      state: "binary"
      oldBinary: BinaryContent | null
      newBinary: BinaryContent | null
    }
  | { state: "error"; message: string }

export type FileTreeNode = {
  name: string
  path: string
  file: ChangedFile | null
  children: FileTreeNode[]
  additions: number
  deletions: number
}

export function statusLetter(file: ChangedFile) {
  return file.status.slice(0, 1).toUpperCase()
}

export function isLargeDiff(file: ChangedFile) {
  return file.additions + file.deletions > LARGE_DIFF_LINES
}

export function isSvgFile(file: ChangedFile) {
  return isSvgPath(file.oldPath) || isSvgPath(file.newPath)
}

let diffCacheKeys = 0

function buildDiffMetadata({
  oldFile,
  newFile,
  ignoreWhitespace,
  stripTrailingCr,
}: DiffData) {
  const name = newFile.fileName ?? oldFile.fileName ?? ""
  const cacheKey = `diff-${++diffCacheKeys}`
  const files = {
    oldFile: {
      name,
      contents: oldFile.content ?? "",
      cacheKey: `${cacheKey}-old`,
    },
    newFile: {
      name,
      contents: newFile.content ?? "",
      cacheKey: `${cacheKey}-new`,
    },
  }
  const metadata = parseDiffFromFile(
    oldFile.content === null ? null : files.oldFile,
    newFile.content === null ? null : files.newFile,
    {
      context: 3,
      ignoreWhitespace,
      preferredDiffLib: "@pierre/patches",
      stripTrailingCr,
    },
  )
  // Lines only unfold next to a hunk, so a diff without one (a rename, a whitespace-only change) gets an
  // empty hunk past the last line, leaving the whole file folded before it.
  const lineCount = metadata.additionLines.length
  return metadata.hunks.length === 0 && lineCount > 0 ?
      processFile(
        `--- ${name}\n+++ ${name}\n@@ -${lineCount},0 +${lineCount},0 @@\n`,
        { cacheKey, ...files },
      )
    : metadata
}

export function expandedHunks(view: PierreFileDiff<unknown>) {
  const { hunksRenderer } = view as unknown as {
    hunksRenderer: DiffHunksRenderer<unknown>
  }
  return hunksRenderer.getExpandedHunksMap()
}

export function hasUnfoldedGap(view: PierreFileDiff<unknown>) {
  const diff = view.fileDiff
  if (!diff || diff.isPartial) {
    return false
  }
  const last = diff.hunks.at(-1)
  const trailing =
    last ?
      diff.additionLines.length - last.additionLineIndex - last.additionCount
    : 0
  for (const [index, region] of expandedHunks(view)) {
    const gap =
      index < diff.hunks.length ? diff.hunks[index].collapsedBefore
      : index === diff.hunks.length ? trailing
      : 0
    if (
      gap > DEFAULT_COLLAPSED_CONTEXT_THRESHOLD &&
      region.fromStart + region.fromEnd > 0
    ) {
      return true
    }
  }
  return false
}

// A card folded and unfolded again would otherwise diff both files again.
const diffMetadataCache = new WeakMap<DiffData, FileDiffMetadata | undefined>()

export function diffMetadata(data: DiffData) {
  if (!diffMetadataCache.has(data)) {
    diffMetadataCache.set(data, buildDiffMetadata(data))
  }
  return diffMetadataCache.get(data)
}

export function hasNoChangedLines(diff: FileDiffMetadata) {
  return diff.hunks.every(
    (hunk) => hunk.additionLines === 0 && hunk.deletionLines === 0,
  )
}

export function isEmptyFile({ oldFile, newFile }: DiffData) {
  return !oldFile.content && !newFile.content
}

export function viewPlaceholderHeight(file: ChangedFile, split: boolean) {
  if (file.isBinary) {
    return isImagePath(file.oldPath) || isImagePath(file.newPath) ?
        IMAGE_BODY_HEIGHT
      : COLLAPSED_BODY_HEIGHT
  }
  const rows = split ? file.splitRows : file.unifiedRows
  const textHeight =
    rows === 0 && file.hunkRows === 0 ?
      COLLAPSED_BODY_HEIGHT
    : 2 * VIEW_SPACING +
      rows * VIEW_LINE_HEIGHT +
      file.hunkRows * (VIEW_SEPARATOR_HEIGHT + 2 * VIEW_SPACING)
  return textHeight + (isSvgFile(file) ? IMAGE_BODY_HEIGHT : 0)
}

export function fileTree(files: ChangedFile[]) {
  const root: FileTreeNode = {
    name: "",
    path: "",
    file: null,
    children: [],
    additions: 0,
    deletions: 0,
  }
  for (const file of files) {
    const parts = fileName(file).split("/")
    let node = root
    for (const [index, name] of parts.entries()) {
      const path = node.path ? `${node.path}/${name}` : name
      let child = node.children.find((candidate) => candidate.name === name)
      if (!child) {
        child = {
          name,
          path,
          file: null,
          children: [],
          additions: 0,
          deletions: 0,
        }
        node.children.push(child)
      }
      child.additions += file.additions
      child.deletions += file.deletions
      if (index === parts.length - 1) {
        child.file = file
      }
      node = child
    }
  }
  const sort = (nodes: FileTreeNode[]) => {
    nodes.sort(
      (left, right) =>
        Number(left.file !== null) - Number(right.file !== null) ||
        left.name.localeCompare(right.name),
    )
    nodes.forEach((node) => sort(node.children))
  }
  sort(root.children)
  return root.children
}

export function changedLines(files: ChangedFile[]) {
  return files.reduce(
    (total, file) => ({
      additions: total.additions + file.additions,
      deletions: total.deletions + file.deletions,
    }),
    { additions: 0, deletions: 0 },
  )
}

export function flattenTree(nodes: FileTreeNode[], files: ChangedFile[] = []) {
  for (const node of nodes) {
    if (node.file) {
      files.push(node.file)
    }
    flattenTree(node.children, files)
  }
  return files
}

type Loader = (file: ChangedFile) => Promise<FileDiff>

type LoaderState = {
  load: Loader | null
  queued: ChangedFile[]
  requested: ChangedFile[]
  started: Set<string>
  inFlight: number
}

function freshLoader(load: Loader | null): LoaderState {
  return {
    load,
    queued: [],
    requested: [],
    started: new Set(),
    inFlight: 0,
  }
}

const NO_ENTRIES: Record<string, DiffEntry> = {}

type LoadedEntries = {
  scope: unknown
  entries: Record<string, DiffEntry>
  readers: Record<string, Loader>
}

export function withLoadedEntry(
  loaded: LoadedEntries,
  scope: unknown,
  key: string,
  entry: DiffEntry,
  load: Loader,
) {
  const isSameScope = loaded.scope === scope
  const entries = isSameScope ? loaded.entries : {}
  const readers = isSameScope ? loaded.readers : {}
  const shown = entries[key]
  if (shown && sameDiff(shown, entry)) {
    return readers[key] === load ?
        loaded
      : { scope, entries, readers: { ...readers, [key]: load } }
  }
  return {
    scope,
    entries: { ...entries, [key]: entry },
    readers: { ...readers, [key]: load },
  }
}

export function withListedEntries(
  loaded: LoadedEntries,
  listed: ReadonlySet<string>,
) {
  const keys = Object.keys(loaded.entries)
  if (keys.every((key) => listed.has(key))) {
    return loaded
  }
  const kept = keys.filter((key) => listed.has(key))
  return {
    scope: loaded.scope,
    entries: Object.fromEntries(kept.map((key) => [key, loaded.entries[key]])),
    readers: Object.fromEntries(kept.map((key) => [key, loaded.readers[key]])),
  }
}

// A new `scope` empties the cards. A new loader in the same scope keeps each diff on screen until its reread lands.
export function useDiffLoader(
  keyOf: (file: ChangedFile) => string,
  load: Loader | null,
  scope: unknown,
  listed: ChangedFile[] | undefined,
  ignoreWhitespace: boolean,
  isWorktreeHead: (file: ChangedFile) => boolean,
) {
  const [loaded, setLoaded] = useState<LoadedEntries>({
    scope,
    entries: {},
    readers: {},
  })
  const loader = useRef(freshLoader(load))
  const isSameScope = loaded.scope === scope
  const entries = isSameScope ? loaded.entries : NO_ENTRIES

  // A request replaces the queue, so files scrolled past before a worker picked them up free their slot.
  const request = useCallback(
    (files: ChangedFile[]) => {
      if (!load) {
        return
      }
      if (loader.current.load !== load) {
        loader.current = freshLoader(load)
        const keys = new Set(listed?.map(keyOf))
        setLoaded((current) => withListedEntries(current, keys))
      }
      const state = loader.current
      state.requested = files
      state.queued = files.filter((file) => !state.started.has(keyOf(file)))
      const drain = async () => {
        for (
          let file = state.queued.shift();
          file;
          file = state.queued.shift()
        ) {
          const key = keyOf(file)
          state.started.add(key)
          const entry = await load(file)
            .then((diff): DiffEntry =>
              diff.isBinary ?
                {
                  state: "binary",
                  oldBinary: binaryContent(diff.oldBinary),
                  newBinary: binaryContent(diff.newBinary),
                }
              : {
                  state: "loaded",
                  data: {
                    oldFile: {
                      fileName: diff.oldFileName,
                      content: diff.oldContent,
                    },
                    newFile: {
                      fileName: diff.newFileName,
                      content: diff.newContent,
                    },
                    ignoreWhitespace,
                    // Git applies line-ending conversion when reading working-tree files.
                    stripTrailingCr: isWorktreeHead(file),
                  },
                },
            )
            .catch((message: unknown): DiffEntry => ({
              state: "error",
              message: String(message),
            }))
          if (loader.current !== state) {
            return
          }
          setLoaded((current) =>
            withLoadedEntry(current, scope, key, entry, load),
          )
        }
      }
      while (
        state.inFlight < MAX_CONCURRENT_DIFF_LOADS &&
        state.queued.length > 0
      ) {
        state.inFlight += 1
        void drain().finally(() => {
          state.inFlight -= 1
        })
      }
    },
    [ignoreWhitespace, isWorktreeHead, keyOf, listed, load, scope],
  )

  const retryFailed = () => {
    const state = loader.current
    for (const [key, entry] of Object.entries(entries)) {
      if (entry.state === "error") {
        state.started.delete(key)
      }
    }
    request(state.requested)
  }

  const isOutdated = (file: ChangedFile) => {
    const reader = isSameScope ? loaded.readers[keyOf(file)] : undefined
    return reader !== undefined && reader !== load
  }

  return { entries, isOutdated, request, retryFailed }
}
