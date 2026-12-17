import type { OperationResult } from "@workspace/app/lib/generated/OperationResult"
import type { RefUpdate } from "@workspace/app/lib/generated/RefUpdate"
import { peel } from "./history"
import type { Repository, Worktree, FileEntry, Files } from "./repository"

export function snapshotRefs(repo: Repository) {
  return new Map(
    [...repo.refs]
      .filter(([ref]) => /^refs\/(heads|tags|remotes)\//.test(ref))
      .map(([ref, value]) => [ref, repo.refs.get(value) ?? value]),
  )
}

export function completed(
  repo: Repository,
  before: Map<string, string>,
  summary: string,
) {
  const after = snapshotRefs(repo)
  const updates = [...new Set([...before.keys(), ...after.keys()])]
    .sort()
    .flatMap((reference) => {
      const was = before.get(reference) ?? ""
      const now = after.get(reference) ?? ""
      return was === now ?
          []
        : [{ reference, before: was, after: now } satisfies RefUpdate]
    })
  return { outcome: "completed", summary, updates } satisfies OperationResult
}

export function failed(message: string, files: string[] = []) {
  return { outcome: "failed", message, files } satisfies OperationResult
}

export function attachedBranch(worktree: Worktree) {
  return worktree.head.startsWith("refs/heads/") ?
      worktree.head.slice(11)
    : null
}

export function headFiles(repo: Repository, worktree: Worktree) {
  return (
    repo.commits.get(peel(repo, worktree.head))?.files ??
    new Map<string, FileEntry>()
  )
}

export function setHead(repo: Repository, worktree: Worktree, sha: string) {
  if (attachedBranch(worktree) === null) worktree.head = sha
  else repo.setRefTip(worktree.head, sha)
}

export function cleanMessage(message: string) {
  return message
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/^\n+|\n+$/g, "")
    .replace(/\n{3,}/g, "\n\n")
}

export function nextIdentity(repo: Repository) {
  repo.clock = Math.max(repo.clock + 1, repo.wallClock?.() ?? repo.clock)
  return { ...repo.identity, timestamp: repo.clock }
}

export function sameEntry(left?: FileEntry, right?: FileEntry) {
  return left?.oid === right?.oid && left?.mode === right?.mode
}

export function setFile(files: Files, path: string, entry?: FileEntry) {
  if (entry) files.set(path, entry)
  else files.delete(path)
}
