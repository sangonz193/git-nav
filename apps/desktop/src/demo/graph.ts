import type { CommitTuple } from "../lib/generated/CommitTuple"
import type { DemoHandlers } from "./handlers"
import type { GraphWindowComplete } from "../lib/generated/GraphWindowComplete"
import { peel, primaryRef, reachable, tryResolve } from "./history"
import { isoDate, subject, worktreeAt, type Repository } from "./repository"

type CommitFields = [
  CommitTuple[0],
  CommitTuple[1],
  CommitTuple[2],
  CommitTuple[3],
  CommitTuple[4],
  CommitTuple[5],
]

export function laneLayout(reservedTip?: string) {
  const lanes: (string | null)[] = []
  function laneFor(sha: string) {
    const waiting = lanes.indexOf(sha)
    if (waiting >= 0) return waiting
    const available = lanes.findIndex(
      (value, index) => value === null && (!reservedTip || index > 0),
    )
    return available < 0 ? lanes.push(null) - 1 : available
  }
  return ([sha, parents, author, date, refs, title]: CommitFields) => {
    if (reservedTip && !lanes.length) lanes.push(null)
    const lane = sha === reservedTip ? 0 : laneFor(sha)
    if (sha === reservedTip) reservedTip = undefined
    const incoming = lanes.flatMap((waiting, index) =>
      waiting === sha ? [index] : [],
    )
    for (const index of incoming) lanes[index] = null
    lanes[lane] = parents[0] ?? null
    const parentLanes = parents.map((parent, index) => {
      const target = index === 0 ? lane : laneFor(parent)
      lanes[target] = parent
      return target
    })
    while (lanes.at(-1) === null) lanes.pop()
    return [
      sha,
      parents,
      author,
      date,
      refs,
      title,
      lane,
      parentLanes,
      lanes.length,
      incoming,
      lanes.map(Boolean),
    ] satisfies CommitTuple
  }
}

function rows(repo: Repository, path: string, reserveDefault: boolean) {
  const { head } = worktreeAt(repo, path)
  const decorations = new Map<string, string[]>()
  for (const ref of [...repo.refs.keys()].sort()) {
    const sha = peel(repo, ref)
    const label = ref.startsWith("refs/tags/") ? `tag: ${ref}` : ref
    decorations.set(sha, [label, ...(decorations.get(sha) ?? [])])
  }
  const tip = peel(repo, head)
  decorations.set(tip, [
    repo.refs.has(head) ? `HEAD -> ${head}` : "HEAD",
    ...(decorations.get(tip) ?? []).filter((ref) => ref !== head),
  ])
  const refs = [...repo.refs.keys()].filter((name) =>
    /^refs\/(heads|tags|remotes)\//.test(name),
  )
  const tips = [
    ...refs.map((ref) => peel(repo, ref)),
    ...[...repo.worktrees.values()].map((worktree) =>
      peel(repo, worktree.head),
    ),
    ...repo.stashes.flatMap(({ base }) => (base ? [base] : [])),
  ]
  const pending = reachable(repo, tips)
  const children = new Map<string, number>()
  for (const sha of pending) {
    for (const parent of repo.commits.get(sha)!.parents) {
      children.set(parent, (children.get(parent) ?? 0) + 1)
    }
  }
  const ordered = [...pending].sort(
    (a, b) =>
      repo.commits.get(b)!.committer.timestamp -
      repo.commits.get(a)!.committer.timestamp,
  )
  const primary = primaryRef(repo)
  const primaryTip =
    reserveDefault ? tryResolve(repo, path, primary) : undefined
  const local = repo.refs.get(
    primary.replace(/^refs\/remotes\/[^/]+\//, "refs/heads/"),
  )
  const reserved =
    primaryTip && local && reachable(repo, [local]).has(primaryTip) ?
      local
    : primaryTip
  const layout = laneLayout(reserved)
  const result: CommitTuple[] = []
  while (pending.size) {
    const sha = ordered.find(
      (hash) => pending.has(hash) && !children.get(hash),
    )!
    const commit = repo.commits.get(sha)!
    pending.delete(sha)
    for (const parent of commit.parents)
      children.set(parent, children.get(parent)! - 1)
    result.push(
      layout([
        sha,
        commit.parents,
        commit.author.name,
        isoDate(commit.committer),
        decorations.get(sha) ?? [],
        subject(commit.message),
      ]),
    )
  }
  return result
}

export function graphHandlers(repo: Repository) {
  return {
    reference_picker_commits: ({ repoPath }) =>
      rows(repo, repoPath, false).slice(0, 250),
    stream_commit_graph: ({ repoPath, offset = 0, limit = 2_000 }) => {
      if (!Number.isInteger(offset) || offset < 0)
        throw new Error("offset must be a non-negative integer.")
      if (!Number.isInteger(limit) || limit < 1)
        throw new Error("limit must be a positive integer.")
      const all = rows(repo, repoPath, true)
      const page = all.slice(offset, offset + limit)
      const batches = new Array<CommitTuple[]>()
      for (let index = 0; index < page.length; index += 500)
        batches.push(page.slice(index, index + 500))
      return {
        batches,
        done: {
          hasMore: offset + limit < all.length,
        } satisfies GraphWindowComplete,
      }
    },
  } satisfies DemoHandlers
}
