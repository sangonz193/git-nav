import type { CommandArgs } from "@workspace/ipc/commands"
import type { DemoHandlers } from "./handlers"
import { resolve } from "./history"
import {
  cleanMessage,
  completed,
  failed,
  headFiles,
  nextIdentity,
  snapshotRefs,
  sameEntry,
  setFile,
} from "./mutations"
import { tagObject } from "./objects"
import { stashPush, stashRestore } from "./stash-writes"
import {
  refName,
  worktreeAt,
  type Files,
  type Repository,
  type Worktree,
} from "./repository"

type CheckoutArgs = CommandArgs<"checkout_ref">

function validateName(name: string) {
  if (
    name === "HEAD" ||
    name.startsWith("-") ||
    /[~^:?*[\\]|\.\.|@\{|\.$/.test(name) ||
    [...name].some(
      (character) => character <= " " || character.charCodeAt(0) === 127,
    ) ||
    name
      .split("/")
      .some((part) => !part || part.startsWith(".") || part.endsWith(".lock"))
  ) {
    throw new Error(`${name} is not a name Git can use.`)
  }
}

function collides(repo: Repository, ref: string, source?: string) {
  return [...repo.refs.keys()]
    .sort()
    .find(
      (name) =>
        name !== source &&
        (name.startsWith(`${ref}/`) || ref.startsWith(`${name}/`)),
    )
}

function collisionReason(ref: string, conflict: string) {
  return `'${conflict}' exists; cannot create '${ref}'`
}

export function worktreeOn(repo: Repository, head: string) {
  return [...repo.worktrees.values()].find((worktree) => worktree.head === head)
}

export function switchFiles(
  repo: Repository,
  worktree: Worktree,
  target: Files,
) {
  const previous = headFiles(repo, worktree)
  const incoming = [...new Set([...previous.keys(), ...target.keys()])]
    .sort()
    .filter((path) => !sameEntry(previous.get(path), target.get(path)))
  const blocked = incoming.filter((path) => {
    const index = worktree.index.get(path)
    const next = target.get(path)
    return (
      !sameEntry(index, next) &&
      (!sameEntry(index, previous.get(path)) ||
        !sameEntry(index, worktree.files.get(path)))
    )
  })
  if (blocked.length) {
    const untracked = blocked.every(
      (path) => !worktree.index.has(path) && worktree.files.has(path),
    )
    const what =
      untracked ?
        "The following untracked working tree files"
      : "Your local changes to the following files"
    const action =
      untracked ? "move or remove them" : "commit your changes or stash them"
    return failed(
      `error: ${what} would be overwritten by checkout:\n\t${blocked.join("\n\t")}\nPlease ${action} before you switch branches.\nAborting`,
    )
  }
  for (const path of incoming) {
    const next = target.get(path)
    if (!sameEntry(worktree.index.get(path), next))
      setFile(worktree.files, path, next)
    setFile(worktree.index, path, next)
  }
  return null
}

export function refHandlers(repo: Repository) {
  function upstream(reference: string) {
    return [
      reference,
      `refs/heads/${reference}`,
      `refs/remotes/${reference}`,
    ].find((ref) => /^refs\/(heads|remotes)\//.test(ref) && repo.refs.has(ref))
  }

  function checkout({ repoPath, reference, options }: CheckoutArgs) {
    const worktree = worktreeAt(repo, repoPath)
    if (worktree.conflicts?.size)
      return failed("error: you need to resolve your current index first")
    const before = snapshotRefs(repo)
    const source = upstream(reference)
    const remote = source?.startsWith("refs/remotes/") ? source : null
    const remoteMatches = [...repo.refs.keys()].filter(
      (ref) =>
        ref.startsWith("refs/remotes/") &&
        ref.split("/").slice(3).join("/") === reference,
    )
    const inferred =
      (
        !source &&
        !options.detach &&
        !options.create &&
        remoteMatches.length === 1
      ) ?
        remoteMatches[0]
      : null
    const branch =
      options.create ??
      (options.track && remote ?
        remote.split("/").slice(3).join("/")
      : reference)
    const create = Boolean(
      options.create || (options.track && remote) || inferred,
    )
    const ref = `refs/heads/${branch}`
    if (options.create != null) validateName(options.create)
    if (!options.detach && create && repo.refs.has(ref))
      return failed(`fatal: a branch named '${branch}' already exists`)
    if (!options.detach && !create && !repo.refs.has(ref)) {
      return (
          source ||
            repo.tags.has(repo.refs.get(`refs/tags/${reference}`) ?? "") ||
            /^[a-f\d]{7,40}$/.test(reference)
        ) ?
          failed(
            `fatal: a branch is expected, got '${reference}'\nhint: If you want to detach HEAD at the commit, try again with the --detach option.`,
          )
        : failed(`fatal: invalid reference: ${reference}`)
    }
    const occupied = !options.detach && worktreeOn(repo, ref)
    if (occupied && occupied !== worktree)
      return failed(
        `fatal: '${branch}' is already used by worktree at '${occupied.path}'`,
      )
    const collision = create && collides(repo, ref)
    if (collision)
      return failed(
        `fatal: cannot lock ref '${ref}': ${collisionReason(ref, collision)}`,
      )
    if (options.track && !source && !inferred)
      return failed(
        `fatal: cannot set up tracking information; starting point '${reference}' is not a branch`,
      )
    let sha
    try {
      sha = resolve(
        repo,
        repoPath,
        inferred ?? (!options.detach && !create ? ref : reference),
      )
    } catch {
      return failed(`fatal: invalid reference: ${reference}`)
    }
    const stashCount = repo.stashes.length
    if (options.stash) {
      const stashed = stashPush(
        repo,
        worktree,
        "git-nav: set aside before checkout",
        true,
      )
      if (stashed.outcome === "failed") return stashed
    }
    const madeStash = repo.stashes.length > stashCount
    const refusal = switchFiles(repo, worktree, repo.commits.get(sha)!.files)
    if (refusal) return refusal
    if (create && !options.detach) {
      repo.refs.set(ref, sha)
      const track = options.track ? source : (inferred ?? remote)
      if (track) repo.upstreams.set(branch, track)
    }
    worktree.head = options.detach ? sha : ref
    const restored = madeStash ? stashRestore(repo, worktree, 0, "pop") : null
    const suffix =
      restored?.outcome === "failed" ?
        " The set aside changes conflicted, so they are still in the stash and the files carry conflict markers."
      : ""
    return completed(
      repo,
      before,
      `Checked out ${options.create ?? (options.detach ? refName(reference) : reference)}.${suffix}`,
    )
  }

  return {
    checkout_ref: checkout,
    create_branch: ({ repoPath, name, startPoint, options }) => {
      validateName(name)
      const sha = resolve(repo, repoPath, startPoint)
      if (options.checkout)
        return checkout({
          repoPath,
          reference: startPoint,
          options: {
            create: name,
            detach: false,
            track: options.track,
            stash: false,
          },
        })
      const ref = `refs/heads/${name}`
      if (repo.refs.has(ref))
        return failed(`fatal: a branch named '${name}' already exists`)
      const collision = collides(repo, ref)
      if (collision)
        return failed(
          `fatal: cannot lock ref '${ref}': ${collisionReason(ref, collision)}`,
        )
      const source = upstream(startPoint)
      if (options.track && !source)
        return failed(
          `fatal: cannot set up tracking information; starting point '${startPoint}' is not a branch`,
        )
      const before = snapshotRefs(repo)
      repo.refs.set(ref, sha)
      if (source && (options.track || source.startsWith("refs/remotes/")))
        repo.upstreams.set(name, source)
      return completed(
        repo,
        before,
        `Created ${name} at ${refName(startPoint)}.`,
      )
    },
    rename_branch: ({ repoPath, branch, name }) => {
      worktreeAt(repo, repoPath)
      validateName(name)
      const oldRef = `refs/heads/${branch}`
      const ref = `refs/heads/${name}`
      const sha = repo.refs.get(oldRef)
      if (!sha) return failed(`fatal: no branch named '${branch}'`)
      if (branch !== name && repo.refs.has(ref))
        return failed(`fatal: a branch named '${name}' already exists`)
      const collision = collides(repo, ref, oldRef)
      if (collision)
        return failed(
          `error: ${collisionReason(ref, collision)}\nfatal: branch rename failed`,
        )
      const before = snapshotRefs(repo)
      const previousTips = repo.previousTips.get(oldRef)
      repo.deleteRef(oldRef)
      repo.refs.set(ref, sha)
      if (previousTips) repo.previousTips.set(ref, previousTips)
      const tracking = repo.upstreams.get(branch)
      repo.upstreams.delete(branch)
      if (tracking) repo.upstreams.set(name, tracking)
      for (const worktree of repo.worktrees.values()) {
        if (worktree.head === oldRef) worktree.head = ref
      }
      if (repo.defaultBranch === oldRef) repo.defaultBranch = ref
      return completed(repo, before, `Renamed ${branch} to ${name}.`)
    },
    delete_branch: ({ repoPath, branch, remoteTracking }) => {
      worktreeAt(repo, repoPath)
      const ref = `refs/${remoteTracking ? "remotes" : "heads"}/${branch}`
      const occupied = worktreeOn(repo, ref)
      if (occupied)
        return failed(
          `error: cannot delete branch '${branch}' used by worktree at '${occupied.path}'`,
        )
      const before = snapshotRefs(repo)
      if (!repo.deleteRef(ref))
        return failed(
          `error: ${remoteTracking ? "remote-tracking " : ""}branch '${branch}' not found`,
        )
      if (!remoteTracking) repo.upstreams.delete(branch)
      return completed(repo, before, `Deleted ${branch}.`)
    },
    create_tag: ({ repoPath, name, target, message }) => {
      validateName(name)
      const sha = resolve(repo, repoPath, target)
      const before = snapshotRefs(repo)
      const ref = `refs/tags/${name}`
      if (repo.refs.has(ref))
        return failed(`fatal: tag '${name}' already exists`)
      const collision = collides(repo, ref)
      if (collision)
        return failed(
          `fatal: cannot lock ref '${ref}': ${collisionReason(ref, collision)}`,
        )
      if (message?.trim()) {
        const annotation = cleanMessage(
          message
            .split("\n")
            .filter((line) => !line.startsWith("#"))
            .join("\n"),
        )
        const tagger = nextIdentity(repo)
        const tagMessage = annotation ? `${annotation}\n` : ""
        const tag = repo.store(tagObject(name, sha, tagger, tagMessage))
        repo.tags.set(tag, { target: sha, tagger, message: tagMessage })
        repo.refs.set(ref, tag)
      } else {
        repo.refs.set(ref, sha)
      }
      return completed(repo, before, `Tagged ${refName(target)} as ${name}.`)
    },
    delete_tag: ({ repoPath, name }) => {
      worktreeAt(repo, repoPath)
      const before = snapshotRefs(repo)
      if (!repo.deleteRef(`refs/tags/${name}`))
        return failed(`error: tag '${name}' not found.`)
      return completed(repo, before, `Deleted tag ${name}.`)
    },
    set_repository_default_branch: ({ repoPath, reference }) => {
      worktreeAt(repo, repoPath)
      if (reference != null) {
        if (!/^refs\/(heads|remotes)\//.test(reference))
          throw new Error("Choose a local or remote-tracking branch.")
        if (!repo.refs.has(reference))
          throw new Error(
            `Default branch ${refName(reference)} no longer exists.`,
          )
      }
      repo.defaultBranch = reference ?? null
      return null
    },
  } satisfies DemoHandlers
}
