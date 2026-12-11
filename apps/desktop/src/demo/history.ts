import { worktreeAt, type Repository } from "./repository"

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
  const refs = [
    name,
    `refs/${name}`,
    `refs/tags/${name}`,
    `refs/heads/${name}`,
    `refs/remotes/${name}`,
    `refs/remotes/${name}/HEAD`,
  ]
  const ref = refs.find((key) => repo.refs.has(key))
  const prefix =
    /^[a-f\d]{4,40}$/i.test(name) ?
      [...repo.objects.keys()].filter((oid) =>
        oid.startsWith(name.toLowerCase()),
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

export function commonAncestor(repo: Repository, left: string, right: string) {
  const leftHistory = reachable(repo, [left])
  const common = [...reachable(repo, [right])].filter((sha) =>
    leftHistory.has(sha),
  )
  const older = reachable(
    repo,
    common.flatMap((sha) => repo.commits.get(sha)!.parents),
  )
  return common
    .filter((sha) => !older.has(sha))
    .sort(
      (a, b) =>
        repo.commits.get(b)!.committer.timestamp -
        repo.commits.get(a)!.committer.timestamp,
    )[0]
}
