import { structuredPatch } from "diff"
import type { ChangedFile } from "@workspace/app/lib/generated/ChangedFile"
import type { FileEntry, Files, Repository } from "./repository"

export const decodeText = new TextDecoder("utf-8", { ignoreBOM: true })
const gitOrder = (a: string, b: string) =>
  a < b ? -1
  : a > b ? 1
  : 0

function patchStats(
  oldBytes: Uint8Array,
  newBytes: Uint8Array,
  ignoreWhitespace: boolean,
) {
  const isBinary =
    oldBytes.subarray(0, 8000).includes(0) ||
    newBytes.subarray(0, 8000).includes(0)
  const stats = {
    additions: 0,
    deletions: 0,
    splitRows: 0,
    unifiedRows: 0,
    hunkRows: 0,
    isBinary,
  }
  if (isBinary || oldBytes === newBytes) return stats
  const text = (bytes: Uint8Array) => {
    const value = decodeText.decode(bytes)
    return ignoreWhitespace ? value.replace(/[^\S\n]/g, "") : value
  }
  const { hunks } = structuredPatch(
    "",
    "",
    text(oldBytes),
    text(newBytes),
    undefined,
    undefined,
    { context: 3 },
  )
  for (const [index, hunk] of hunks.entries()) {
    if (index || hunk.oldStart > 1) stats.hunkRows++
    let additions = 0
    let deletions = 0
    let trailing = 0
    for (const line of hunk.lines) {
      if (line.startsWith("\\")) continue
      if (line.startsWith("+")) {
        additions++
        trailing = 0
      } else {
        if (line.startsWith(" ") || additions) {
          stats.splitRows += Math.max(additions, deletions)
          additions = deletions = 0
        }
        if (line.startsWith("-")) {
          deletions++
          trailing = 0
        } else {
          stats.splitRows++
          trailing++
        }
      }
      stats.unifiedRows++
      if (line.startsWith("+")) stats.additions++
      if (line.startsWith("-")) stats.deletions++
    }
    stats.splitRows += Math.max(additions, deletions)
    if (
      index === hunks.length - 1 &&
      trailing >= 3 &&
      !hunk.lines.some((line) => line.startsWith("\\"))
    )
      stats.hunkRows++
  }
  return stats
}

function chunks(bytes: Uint8Array) {
  const counts = new Map<string, number>()
  for (let start = 0, end = 0; end < bytes.length; end++) {
    if (bytes[end] !== 10 && end - start < 63 && end < bytes.length - 1)
      continue
    const key = String.fromCharCode(...bytes.subarray(start, end + 1))
    counts.set(key, (counts.get(key) ?? 0) + key.length)
    start = end + 1
  }
  return counts
}

function similarity(oldBytes: Uint8Array, newBytes: Uint8Array) {
  const right = chunks(newBytes)
  let shared = 0
  for (const [key, count] of chunks(oldBytes))
    shared += Math.min(count, right.get(key) ?? 0)
  return shared / Math.max(oldBytes.length, newBytes.length)
}

export function differences(
  repo: Repository,
  left: Files,
  right: Files,
  {
    ignoreWhitespace = false,
    worktreeIndex,
  }: { ignoreWhitespace?: boolean; worktreeIndex?: Files } = {},
) {
  const files: ChangedFile[] = []
  const deleted = [...left.keys()]
    .filter((path) => !right.has(path))
    .sort(gitOrder)
  const added = [...right.keys()]
    .filter((path) => !left.has(path))
    .sort(gitOrder)
  const bytes = (entry: FileEntry) => repo.objects.get(entry.oid)!.bytes
  const empty = new Uint8Array()

  function add(oldPath: string | null, newPath: string | null, status: string) {
    const oldEntry = oldPath === null ? undefined : left.get(oldPath)
    const newEntry = newPath === null ? undefined : right.get(newPath)
    const oldOid = oldEntry?.oid ?? null
    const newOid = newEntry?.oid ?? null
    const stats = patchStats(
      oldEntry ? bytes(oldEntry) : empty,
      newEntry ? bytes(newEntry) : empty,
      ignoreWhitespace,
    )
    if (oldOid === newOid) stats.isBinary = false
    if (
      ignoreWhitespace &&
      status === "modified" &&
      !stats.unifiedRows &&
      !stats.isBinary &&
      oldEntry?.mode === newEntry?.mode
    )
      return
    files.push({
      oldPath,
      newPath,
      status,
      oldOid,
      newOid:
        (
          worktreeIndex &&
          newPath !== null &&
          worktreeIndex.get(newPath)?.oid !== newOid
        ) ?
          null
        : newOid,
      ...stats,
    })
  }

  const candidates = deleted
    .flatMap((oldPath) =>
      added.map((newPath) => {
        const oldEntry = left.get(oldPath)!
        const newEntry = right.get(newPath)!
        return {
          oldPath,
          newPath,
          score:
            oldEntry.oid === newEntry.oid ?
              1
            : similarity(bytes(oldEntry), bytes(newEntry)),
          sameName: Number(
            oldPath.split("/").at(-1) === newPath.split("/").at(-1),
          ),
        }
      }),
    )
    .filter(({ score }) => score >= 0.5)
    .sort((a, b) => b.score - a.score || b.sameName - a.sameName)
  const removed = new Set<string>()
  const renamed = new Set<string>()
  for (const { oldPath, newPath } of candidates) {
    if (removed.has(oldPath) || renamed.has(newPath)) continue
    removed.add(oldPath)
    renamed.add(newPath)
    add(oldPath, newPath, "renamed")
  }
  for (const path of deleted) if (!removed.has(path)) add(path, null, "deleted")
  for (const path of added) if (!renamed.has(path)) add(null, path, "added")
  for (const [path, entry] of left) {
    const next = right.get(path)
    if (next && (next.oid !== entry.oid || next.mode !== entry.mode))
      add(path, path, "modified")
  }
  return files.sort((a, b) =>
    gitOrder((a.newPath ?? a.oldPath)!, (b.newPath ?? b.oldPath)!),
  )
}

export function trackedFiles(index: Pick<Files, "has">, files: Files) {
  return new Map([...files].filter(([path]) => index.has(path)))
}

export function untrackedFiles(
  repo: Repository,
  index: Pick<Files, "has">,
  files: Files,
) {
  return [...files.keys()]
    .filter((path) => !index.has(path))
    .sort(gitOrder)
    .map((path) => {
      const bytes = repo.objects.get(files.get(path)!.oid)!.bytes
      const isBinary = bytes.includes(0)
      const text = isBinary ? "" : decodeText.decode(bytes)
      const lines =
        text ? text.split("\n").length - Number(text.endsWith("\n")) : 0
      return {
        status: "added",
        oldPath: null,
        newPath: path,
        oldOid: null,
        newOid: null,
        isBinary,
        additions: lines,
        deletions: 0,
        splitRows: lines,
        unifiedRows: lines,
        hunkRows: 0,
      } satisfies ChangedFile
    })
}
