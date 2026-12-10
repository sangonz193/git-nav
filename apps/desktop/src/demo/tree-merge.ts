import { diffArrays } from "diff"
import { decodeText } from "./changes"
import { gitObject } from "./objects"
import { sameEntry } from "./refs-writes"
import type { FileEntry, Files, Repository } from "./repository"

type Edit = { start: number; end: number; lines: string[] }

function edits(base: string[], next: string[]) {
  const changes = new Array<Edit>()
  let position = 0
  let change: Edit | undefined
  for (const part of diffArrays(base, next)) {
    if (part.added || part.removed) {
      if (!change) {
        change = { start: position, end: position, lines: [] }
        changes.push(change)
      }
      if (part.added) change.lines.push(...part.value)
      else change.end = position += part.value.length
    } else {
      change = undefined
      position += part.value.length
    }
  }
  return changes
}

function editedLines(
  base: string[],
  start: number,
  end: number,
  changes: Edit[],
) {
  const result = []
  let cursor = start
  for (const change of changes) {
    result.push(...base.slice(cursor, change.start), ...change.lines)
    cursor = change.end
  }
  return result.concat(base.slice(cursor, end)).join("")
}

export function mergeText(
  base: string,
  ours: string,
  theirs: string,
  labels: [string, string],
) {
  const lines = (value: string) => value.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const original = lines(base)
  const left = edits(original, lines(ours))
  const right = edits(original, lines(theirs))
  let cursor = 0
  let text = ""
  let conflict = false
  while (left.length || right.length) {
    const start = Math.min(
      left[0]?.start ?? Infinity,
      right[0]?.start ?? Infinity,
    )
    let end = start
    const oursEdits: Edit[] = []
    const theirsEdits: Edit[] = []
    while (left[0]?.start <= end || right[0]?.start <= end) {
      const useLeft =
        (left[0]?.start ?? Infinity) <= (right[0]?.start ?? Infinity)
      const edit = (useLeft ? left : right).shift()!
      end = Math.max(end, edit.end)
      const editsForSide = useLeft ? oursEdits : theirsEdits
      editsForSide.push(edit)
    }
    text += original.slice(cursor, start).join("")
    cursor = end
    const before = original.slice(start, end).join("")
    const leftText = editedLines(original, start, end, oursEdits)
    const rightText = editedLines(original, start, end, theirsEdits)
    if (leftText === rightText || rightText === before) text += leftText
    else if (leftText === before) text += rightText
    else {
      conflict = true
      const endLine = (value: string) =>
        value && !value.endsWith("\n") ? `${value}\n` : value
      text += `<<<<<<< ${labels[0]}\n${endLine(leftText)}=======\n${endLine(rightText)}>>>>>>> ${labels[1]}\n`
    }
  }
  return { text: text + original.slice(cursor).join(""), conflict }
}

export type IndexConflict = {
  base?: FileEntry
  ours?: FileEntry
  theirs?: FileEntry
}

export function mergeTrees(
  repo: Repository,
  base: Files,
  ours: Files,
  theirs: Files,
  labels: [string, string],
) {
  const files: Files = new Map()
  const conflicts = new Map<string, IndexConflict>()
  const bytes = (entry?: FileEntry) =>
    entry ? repo.objects.get(entry.oid)!.bytes : new Uint8Array()
  for (const path of [
    ...new Set([...base.keys(), ...ours.keys(), ...theirs.keys()]),
  ].sort()) {
    const original = base.get(path)
    const left = ours.get(path)
    const right = theirs.get(path)
    let merged
    if (sameEntry(left, right) || sameEntry(right, original)) merged = left
    else if (sameEntry(left, original)) merged = right
    else {
      const mode = left?.mode === original?.mode ? right?.mode : left?.mode
      const canMergeMode =
        left?.mode === right?.mode ||
        left?.mode === original?.mode ||
        right?.mode === original?.mode
      const blobs = [bytes(original), bytes(left), bytes(right)]
      const isText = blobs.every((blob) => !blob.subarray(0, 8000).includes(0))
      if (left && right && mode?.startsWith("100") && canMergeMode && isText) {
        const [before, a, b] = blobs.map((blob) => decodeText.decode(blob))
        const result = mergeText(before, a, b, labels)
        merged = { mode, oid: repo.store(gitObject("blob", result.text)) }
        if (result.conflict)
          conflicts.set(path, { base: original, ours: left, theirs: right })
      } else {
        conflicts.set(path, { base: original, ours: left, theirs: right })
        merged = left ?? right
      }
    }
    if (merged) files.set(path, merged)
  }
  return { files, conflicts }
}
