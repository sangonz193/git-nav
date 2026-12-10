import type { DemoHandlers } from "./handlers"
import { trackedFiles } from "./changes"
import { peel, resolve } from "./history"
import {
  attachedBranch,
  completed,
  failed,
  headFiles,
  nextIdentity,
  sameEntry,
  setFile,
  snapshotRefs,
} from "./mutations"
import {
  isoDate,
  subject,
  worktreeAt,
  type Repository,
  type Worktree,
} from "./repository"
import { mergeTrees } from "./tree-merge"

function removeStash(repo: Repository, index: number) {
  repo.stashes.splice(index, 1)
  if (repo.stashes.length) repo.refs.set("refs/stash", repo.stashes[0].sha)
  else repo.refs.delete("refs/stash")
}

export function stashPush(
  repo: Repository,
  worktree: Worktree,
  message?: string | null,
  includeUntracked = false,
) {
  if (worktree.conflicts?.size)
    return failed("Cannot save the current index state.")
  const before = snapshotRefs(repo)
  const head = headFiles(repo, worktree)
  const index = new Map(worktree.index)
  const tracked = trackedFiles(index, worktree.files)
  const untracked = new Map(
    [...worktree.files].filter(([path]) => !index.has(path)),
  )
  const changed =
    repo.storeTree(head) !== repo.storeTree(index) ||
    repo.storeTree(tracked) !== repo.storeTree(index)
  const summary = "Stashed the uncommitted changes."
  if (!changed && (!includeUntracked || !untracked.size))
    return completed(repo, before, summary)

  const base = peel(repo, worktree.head)
  const branch = attachedBranch(worktree) ?? "(no branch)"
  const short = `${base.slice(0, 7)} ${subject(repo.commits.get(base)!.message)}`
  const identity = nextIdentity(repo)
  const store = (files: typeof index, parents: string[], message: string) =>
    repo.storeCommit({
      files,
      parents,
      message,
      author: identity,
      committer: identity,
    })
  const indexCommit = store(index, [base], `index on ${branch}: ${short}\n`)
  const parents = [base, indexCommit]
  if (includeUntracked)
    parents.push(
      store(untracked, [], `untracked files on ${branch}: ${short}\n`),
    )
  const named = Boolean(message?.trim())
  const description = named ? message! : short
  const sha = store(
    tracked,
    parents,
    `${named ? "On" : "WIP on"} ${branch}: ${description}`,
  )
  repo.stashes.unshift({
    base,
    branch,
    date: isoDate(identity),
    message: subject(description),
    name: "stash@{0}",
    sha,
  })
  repo.refs.set("refs/stash", sha)
  worktree.index = new Map(head)
  worktree.files = new Map([...(includeUntracked ? [] : untracked), ...head])
  return completed(repo, before, summary)
}

export function stashRestore(
  repo: Repository,
  worktree: Worktree,
  index: number,
  action: string,
) {
  const entry = repo.stashes[index]
  const before = snapshotRefs(repo)
  const name = `stash@{${index}}`
  if (!entry) return failed("No stash entries found.")
  if (action === "drop") {
    removeStash(repo, index)
    return completed(repo, before, `Dropped ${name}.`)
  }
  if (worktree.conflicts?.size)
    return failed("Cannot apply a stash in the middle of a merge")
  const stash = repo.commits.get(entry.sha)!
  const base = repo.commits.get(stash.parents[0])!.files
  const extras = repo.commits.get(stash.parents[2])?.files
  const merged = mergeTrees(repo, base, worktree.index, stash.files, [
    "Updated upstream",
    "Stashed changes",
  ])
  const paths = [
    ...new Set([...worktree.index.keys(), ...merged.files.keys()]),
  ].sort()
  const changed = paths.filter(
    (path) =>
      !sameEntry(worktree.index.get(path), merged.files.get(path)) ||
      merged.conflicts.has(path),
  )
  const blocked = changed.filter(
    (path) => !sameEntry(worktree.index.get(path), worktree.files.get(path)),
  )
  if (blocked.length) {
    return failed(
      `error: Your local changes to the following files would be overwritten by merge:\n\t${blocked.join("\n\t")}\nPlease commit your changes or stash them before you merge.\nAborting`,
    )
  }
  for (const path of changed) {
    const next = merged.files.get(path)
    setFile(worktree.files, path, next)
    if (merged.conflicts.has(path)) worktree.index.delete(path)
    else if (merged.conflicts.size || (!worktree.index.has(path) && next))
      setFile(worktree.index, path, next)
  }
  if (merged.conflicts.size) worktree.conflicts = merged.conflicts
  const collisions = [...(extras?.keys() ?? [])].filter((path) =>
    worktree.files.has(path),
  )
  for (const [path, value] of extras ?? []) {
    if (!worktree.files.has(path)) worktree.files.set(path, value)
  }
  if (collisions.length)
    return failed(
      `${collisions.map((path) => `${path} already exists, no checkout`).join("\n")}\nerror: could not restore untracked files from stash`,
      [...merged.conflicts.keys()],
    )
  if (merged.conflicts.size) {
    return failed(
      [...merged.conflicts.keys()]
        .map(
          (path) =>
            `Auto-merging ${path}\nCONFLICT (content): Merge conflict in ${path}`,
        )
        .join("\n"),
      [...merged.conflicts.keys()],
    )
  }
  if (action === "pop") {
    removeStash(repo, index)
    return completed(
      repo,
      before,
      `Restored ${name} and removed it from the stash.`,
    )
  }
  return completed(repo, before, `Applied ${name}.`)
}

export function stashHandlers(repo: Repository) {
  return {
    stash_changes: ({ repoPath, message, includeUntracked }) =>
      stashPush(repo, worktreeAt(repo, repoPath), message, includeUntracked),
    stash_action: ({ repoPath, name, sha, action }) => {
      const worktree = worktreeAt(repo, repoPath)
      if (resolve(repo, repoPath, name) !== sha)
        throw new Error("The stash list changed. Refresh and try again.")
      const index = repo.stashes.findIndex(
        (entry, index) => entry.sha === sha && name === `stash@{${index}}`,
      )
      return stashRestore(repo, worktree, index, action)
    },
  } satisfies DemoHandlers
}
