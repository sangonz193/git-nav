import {
  commitObject,
  gitObject,
  treeObject,
  type Identity,
  type TreeEntry,
} from "./objects"
import type { BranchPullRequest } from "@workspace/ipc/generated/BranchPullRequest"
import type { StashEntry } from "@workspace/ipc/generated/StashEntry"

export type FileEntry = Pick<TreeEntry, "mode" | "oid">
export type Files = Map<string, FileEntry>
export type Commit = {
  parents: string[]
  author: Identity
  committer: Identity
  message: string
  files: Files
}
export type IndexConflict = {
  base?: FileEntry
  ours?: FileEntry
  theirs?: FileEntry
}
export type Worktree = {
  path: string
  head: string
  index: Files
  conflicts?: Map<string, IndexConflict>
  files: Files
}

export function createRepository(path: string) {
  const objects = new Map<string, ReturnType<typeof gitObject>>()
  function store(object: ReturnType<typeof gitObject>) {
    objects.set(object.oid, object)
    return object.oid
  }
  function storeTree(files: Files) {
    const entries: TreeEntry[] = []
    const directories = new Map<string, Files>()
    for (const [path, entry] of files) {
      const slash = path.indexOf("/")
      if (slash < 0) {
        entries.push({ name: path, ...entry })
      } else {
        const directory = path.slice(0, slash)
        const children = directories.get(directory) ?? new Map()
        children.set(path.slice(slash + 1), entry)
        directories.set(directory, children)
      }
    }
    for (const [name, children] of directories) {
      entries.push({ name, mode: "40000", oid: storeTree(children) })
    }
    return store(treeObject(entries))
  }
  const refs = new Map<string, string>()
  const previousTips = new Map<string, Set<string>>()
  function setRefTip(ref: string, sha: string) {
    const previous = refs.get(ref)
    if (previous && previous !== sha) {
      const history = previousTips.get(ref) ?? new Set<string>()
      history.add(previous)
      previousTips.set(ref, history)
    }
    refs.set(ref, sha)
  }
  const commits = new Map<string, Commit>()
  function storeCommit(commit: Commit) {
    const oid = store(
      commitObject({ ...commit, tree: storeTree(commit.files) }),
    )
    commits.set(oid, commit)
    return oid
  }
  function deleteRef(ref: string) {
    previousTips.delete(ref)
    return refs.delete(ref)
  }
  return {
    path,
    objects,
    store,
    storeTree,
    commits,
    storeCommit,
    clock: 0,
    wallClock: undefined as (() => number) | undefined,
    identity: {
      name: "Fieldnotes",
      email: "dev@fieldnotes.example",
      timezone: "+0530",
    },
    tags: new Map<
      string,
      { target: string; tagger: Identity; message: string }
    >(),
    refs,
    previousTips,
    setRefTip,
    deleteRef,
    worktrees: new Map<string, Worktree>(),
    stashes: new Array<StashEntry>(),
    upstreams: new Map<string, string>(),
    remotes: new Map<string, string>(),
    remoteRefs: new Map<string, Map<string, string>>(),
    unfetchedCommits: new Set<string>(),
    pullRequests: new Array<
      Omit<BranchPullRequest, "movedOnRefs"> & {
        headSha: string
        mergeCommitSha: string | null
      }
    >(),
    defaultBranch: null as string | null,
  }
}

export type Repository = ReturnType<typeof createRepository>

export function worktreeAt(repo: Repository, path: string) {
  const worktree = repo.worktrees.get(
    path === `${repo.path}/.git` ? repo.path : path,
  )
  if (!worktree) throw new Error(`Could not open ${path}.`)
  return worktree
}

export function isoDate({ timestamp, timezone }: Identity) {
  const minutes = Number(timezone.slice(1, 3)) * 60 + Number(timezone.slice(3))
  const offset = timezone.startsWith("-") ? -minutes : minutes
  return (
    new Date((timestamp + offset * 60) * 1000).toISOString().slice(0, 19) +
    `${timezone.slice(0, 3)}:${timezone.slice(3)}`
  )
}

export function subject(message: string) {
  return message
    .trimStart()
    .split(/\n\s*\n/, 1)[0]
    .split("\n")
    .map((line) => line.trimEnd())
    .join(" ")
    .trimEnd()
}

export function body(message: string) {
  return message
    .trimStart()
    .split(/\n\s*\n/)
    .slice(1)
    .join("\n\n")
}

export function refName(ref: string) {
  return ref.replace(/^refs\/(heads|tags|remotes)\//, "")
}
