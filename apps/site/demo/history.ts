import type { DemoHandlers } from "./handlers"
import type { BranchSelection } from "@workspace/app/lib/generated/BranchSelection"
import type { CommitDetails } from "@workspace/app/lib/generated/CommitDetails"
import type { RefDivergence } from "@workspace/app/lib/generated/RefDivergence"
import type { TagDetails } from "@workspace/app/lib/generated/TagDetails"
import type { Reference } from "@workspace/app/lib/generated/Reference"
import type { ResolvedRevision } from "@workspace/app/lib/generated/ResolvedRevision"
import { WORKTREE_REF } from "@workspace/app/lib/repository-constants"
import {
  body,
  isoDate,
  refName,
  subject,
  worktreeAt,
  type Repository,
} from "./repository"

export function peel(repo: Repository, value: string) {
  let target = value
  while (repo.refs.has(target)) target = repo.refs.get(target)!
  return repo.tags.get(target)?.target ?? target
}

export function resolve(repo: Repository, path: string, revision: string) {
  const sha = tryResolve(repo, path, revision)
  if (!sha) throw new Error("fatal: Needed a single revision")
  return sha
}

export function tryResolve(repo: Repository, path: string, revision: string) {
  const { head } = worktreeAt(repo, path)
  const [name] = revision.split(/[~^]/)
  const suffix = revision.slice(name.length)
  const modifiers = suffix.match(/\^\{(?:commit)?\}|[~^]\d*/g) ?? []
  const stashMatch = /^(?:refs\/)?stash@\{(\d+)\}$/.exec(name)
  const upstream = /^(.*)@\{(?:upstream|u)\}$/.exec(name)
  const refs = [
    name,
    `refs/${name}`,
    `refs/tags/${name}`,
    `refs/heads/${name}`,
    `refs/remotes/${name}`,
    `refs/remotes/${name}/HEAD`,
  ]
  const ref =
    upstream ?
      repo.upstreams.get(refName(upstream[1] || head))
    : refs.find((key) => repo.refs.has(key))
  const prefix =
    /^[a-f\d]{4,40}$/i.test(name) ?
      [...repo.objects.keys()].filter(
        (oid) =>
          oid.startsWith(name.toLowerCase()) && !repo.unfetchedCommits.has(oid),
      )
    : []
  let sha = peel(
    repo,
    name === "HEAD" || name === "@" ? head
    : stashMatch ? (repo.stashes[Number(stashMatch[1])]?.sha ?? "")
    : (ref ?? (prefix.length === 1 ? prefix[0] : undefined) ?? ""),
  )
  for (const modifier of modifiers) {
    if (modifier.startsWith("^{")) continue
    const count = Number(modifier.slice(1) || 1)
    if (modifier.startsWith("^")) {
      if (count) sha = repo.commits.get(sha)?.parents[count - 1] ?? ""
    } else {
      for (let depth = 0; depth < count && sha; depth++)
        sha = repo.commits.get(sha)?.parents[0] ?? ""
    }
  }
  if (modifiers.join("") === suffix && repo.commits.has(sha)) return sha
}

export function reachable(repo: Repository, tips: string[]) {
  const pending = [...tips]
  const seen = new Set<string>()
  while (pending.length) {
    const sha = pending.pop()!
    const commit = repo.commits.get(sha)
    if (!commit || seen.has(sha)) continue
    seen.add(sha)
    pending.push(...commit.parents)
  }
  return seen
}

export function primaryRef(repo: Repository) {
  return (
    repo.defaultBranch ??
    repo.refs.get("refs/remotes/origin/HEAD") ??
    ["refs/heads/main", "refs/heads/master"].find((ref) =>
      repo.refs.has(ref),
    ) ??
    "HEAD"
  )
}

export function newestFirst(repo: Repository) {
  return (a: string, b: string) =>
    repo.commits.get(b)!.committer.timestamp -
    repo.commits.get(a)!.committer.timestamp
}

export function commonAncestor(repo: Repository, left: string, right: string) {
  const leftHistory = reachable(repo, [left])
  const common = [...reachable(repo, [right])].filter((sha) =>
    leftHistory.has(sha),
  )
  const older = reachable(
    repo,
    common.flatMap((sha) => repo.commits.get(sha)!.parents),
  )
  return common.filter((sha) => !older.has(sha)).sort(newestFirst(repo))[0]
}

export function historyHandlers(repo: Repository) {
  function summary(hash: string) {
    const commit = repo.commits.get(hash)!
    return {
      hash,
      subject: subject(commit.message),
      author: commit.author.name,
      date: isoDate(commit.committer),
    }
  }

  return {
    commit_details: ({ repoPath, hash }) => {
      const commit = repo.commits.get(resolve(repo, repoPath, hash))!
      return {
        authorName: commit.author.name,
        authorEmail: commit.author.email,
        authorDate: isoDate(commit.author),
        committerName: commit.committer.name,
        committerEmail: commit.committer.email,
        committerDate: isoDate(commit.committer),
        body: body(commit.message).trimEnd(),
      } satisfies CommitDetails
    },
    tag_details: ({ repoPath, tag }) => {
      worktreeAt(repo, repoPath)
      const details = repo.tags.get(repo.refs.get(`refs/tags/${tag}`) ?? "")
      return details ?
          ({
            tagger: details.tagger.name,
            taggerEmail: details.tagger.email,
            date: isoDate(details.tagger),
            subject: subject(details.message),
            body: `${body(details.message)}\n`,
          } satisfies TagDetails)
        : null
    },
    resolve_revision: ({ repoPath, revision }) => {
      worktreeAt(repo, repoPath)
      const sha =
        revision === WORKTREE_REF ? "" : resolve(repo, repoPath, revision)
      return {
        sha,
        subject: sha ? summary(sha).subject : "",
      } satisfies ResolvedRevision
    },
    repository_references: ({ repoPath }) => {
      worktreeAt(repo, repoPath)
      return [...repo.refs.keys()]
        .sort()
        .flatMap((revision) => {
          if (
            !/^refs\/(heads|remotes|tags)\//.test(revision) ||
            /^refs\/remotes\/.+\/HEAD$/.test(revision)
          )
            return []
          const sha = peel(repo, revision)
          const tag = repo.tags.get(repo.refs.get(revision)!)
          const date = tag?.tagger ?? repo.commits.get(sha)!.committer
          const kind =
            revision.startsWith("refs/heads/") ? "branch"
            : revision.startsWith("refs/tags/") ? "tag"
            : "remote"
          return [
            {
              reference: {
                kind,
                name: refName(revision),
                revision,
                sha,
                subject: summary(sha).subject,
                date: isoDate(date),
              } satisfies Reference,
              timestamp: date.timestamp,
            },
          ]
        })
        .sort((a, b) => b.timestamp - a.timestamp)
        .map(({ reference }) => reference)
    },
    stash_list: ({ repoPath }) => {
      worktreeAt(repo, repoPath)
      return repo.stashes.map((stash, index) => ({
        ...stash,
        name: `stash@{${index}}`,
      }))
    },
    select_branch_range: ({ repoPath, reference }) => {
      const baseRef = primaryRef(repo)
      if (
        !commonAncestor(
          repo,
          resolve(repo, repoPath, baseRef),
          resolve(repo, repoPath, reference),
        )
      ) {
        throw new Error(
          `Could not find a merge base for ${refName(baseRef)} and ${refName(reference)}.`,
        )
      }
      return { baseRef, headRef: reference } satisfies BranchSelection
    },
    ref_divergence: ({ repoPath, reference, against }) => {
      const left = reachable(repo, [resolve(repo, repoPath, reference)])
      const right = reachable(repo, [resolve(repo, repoPath, against)])
      function exclusive(from: Set<string>, to: Set<string>) {
        return [...from].filter((sha) => !to.has(sha)).sort(newestFirst(repo))
      }
      const ahead = exclusive(left, right)
      const behind = exclusive(right, left)
      return {
        ahead: ahead.slice(0, 100).map(summary),
        behind: behind.slice(0, 100).map(summary),
        aheadTotal: ahead.length,
        behindTotal: behind.length,
      } satisfies RefDivergence
    },
  } satisfies DemoHandlers
}
