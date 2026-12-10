import type { DemoHandlers } from "./handlers"
import { commonAncestor, peel, resolve } from "./history"
import {
  cleanMessage,
  completed,
  failed,
  headFiles,
  nextIdentity,
  sameEntry,
  snapshotRefs,
} from "./mutations"
import { worktreeOn } from "./refs-writes"
import {
  refName,
  worktreeAt,
  type Files,
  type Repository,
  type Worktree,
} from "./repository"
import { mergeTrees } from "./tree-merge"

export function hasTrackedEdits(repo: Repository, worktree: Worktree) {
  const committed = headFiles(repo, worktree)
  return (
    Boolean(worktree.conflicts?.size) ||
    committed.size !== worktree.index.size ||
    [...worktree.index].some(
      ([path, entry]) =>
        !sameEntry(entry, committed.get(path)) ||
        !sameEntry(entry, worktree.files.get(path)),
    )
  )
}

export function checkCleanBranch(repo: Repository, branch: string) {
  const worktree = worktreeOn(repo, `refs/heads/${branch}`)
  if (worktree && hasTrackedEdits(repo, worktree))
    throw new Error(`${worktree.path} has uncommitted changes.`)
  return worktree
}

export function untrackedCheckoutError(
  worktree: Worktree | undefined,
  tree: Files,
  action: "merge" | "checkout" = "merge",
) {
  if (!worktree) return
  const paths = [...worktree.files.keys()]
    .filter((path) => !worktree.index.has(path) && tree.has(path))
    .sort()
  if (!paths.length) return
  const instruction = action === "merge" ? "merge" : "switch branches"
  return `error: The following untracked working tree files would be overwritten by ${action}:\n\t${paths.join("\n\t")}\nPlease move or remove them before you ${instruction}.\nAborting`
}

export function replaceCheckout(worktree: Worktree, tree: Files, mode: string) {
  if (mode === "soft") return
  if (mode === "hard") {
    const extras = [...worktree.files].filter(
      ([path]) => !worktree.index.has(path) && !worktree.conflicts?.has(path),
    )
    worktree.files = new Map([...extras, ...tree])
  }
  worktree.index = new Map(tree)
  worktree.conflicts?.clear()
}

export function moveBranch(
  repo: Repository,
  branch: string,
  sha: string,
  worktree?: Worktree,
) {
  repo.refs.set(`refs/heads/${branch}`, sha)
  if (worktree) replaceCheckout(worktree, repo.commits.get(sha)!.files, "hard")
}

function mergeMessage(repo: Repository, source: string, into: string) {
  const label = refName(source)
  const ref = [
    source,
    `refs/tags/${source}`,
    `refs/heads/${source}`,
    `refs/remotes/${source}`,
  ].find((candidate) => repo.refs.has(candidate))
  const kind =
    ref?.startsWith("refs/tags/") ? "tag"
    : ref?.startsWith("refs/remotes/") ? "remote-tracking branch"
    : ref ? "branch"
    : "commit"
  const annotation =
    kind === "tag" ?
      repo.tags.get(repo.refs.get(ref!)!)?.message.trimEnd()
    : null
  const title = `Merge ${kind} '${label}'${into === "main" || into === "master" ? "" : ` into ${into}`}`
  return annotation ? `${title}\n\n${annotation}` : title
}

export function branchHistoryHandlers(repo: Repository) {
  return {
    merge_ref: ({ repoPath, source, into, options }) => {
      const target = resolve(repo, repoPath, source)
      const head = resolve(repo, repoPath, `refs/heads/${into}`)
      const worktree = checkCleanBranch(repo, into)
      const ancestor = commonAncestor(repo, head, target)
      const before = snapshotRefs(repo)
      const label = refName(source)
      const mergedSummary = `Merged ${label} into ${into}.`
      const squash = options.mode === "squash"
      if (squash && !options.message?.trim())
        throw new Error("A squash merge needs a commit message.")
      if (ancestor === target) {
        return completed(
          repo,
          before,
          squash ?
            `${into} already has every change in ${label}.`
          : mergedSummary,
        )
      }
      if (ancestor === head && !squash && options.mode !== "noFastForward") {
        const collision = untrackedCheckoutError(
          worktree,
          repo.commits.get(target)!.files,
        )
        if (collision) return failed(collision)
        moveBranch(repo, into, target, worktree)
        return completed(repo, before, mergedSummary)
      }
      if (options.mode === "fastForwardOnly")
        return failed("fatal: Not possible to fast-forward, aborting.")
      if (!ancestor)
        return failed("fatal: refusing to merge unrelated histories")
      const ours = repo.commits.get(head)!.files
      const { files, conflicts } = mergeTrees(
        repo,
        repo.commits.get(ancestor)!.files,
        ours,
        repo.commits.get(target)!.files,
        ["HEAD", label],
      )
      const collision = untrackedCheckoutError(worktree, files)
      if (collision) return failed(collision)
      if (conflicts.size) {
        const paths = [...conflicts.keys()]
        const output = paths
          .map(
            (path) =>
              `Auto-merging ${path}\nCONFLICT (content): Merge conflict in ${path}`,
          )
          .join("\n")
        return failed(
          `${output}\nAutomatic merge failed; fix conflicts and then commit the result.`,
          paths,
        )
      }
      if (squash && repo.storeTree(ours) === repo.storeTree(files)) {
        return completed(
          repo,
          before,
          `${into} already has every change in ${label}.`,
        )
      }
      const committer = nextIdentity(repo)
      const message = cleanMessage(
        options.message?.trim() || mergeMessage(repo, source, into),
      )
      const sha = repo.storeCommit({
        parents: squash ? [head] : [head, target],
        files,
        author: committer,
        committer,
        message: `${message}\n`,
      })
      moveBranch(repo, into, sha, worktree)
      return completed(
        repo,
        before,
        squash ?
          `Squashed ${label} into a single commit on ${into}.`
        : mergedSummary,
      )
    },
    reset_branch: ({ repoPath, target, mode, branch, moveOnly }) => {
      const sha = resolve(repo, repoPath, target)
      const worktree = worktreeOn(repo, `refs/heads/${branch}`)
      if (moveOnly && worktree)
        return failed(
          `fatal: cannot force update the branch '${branch}' used by worktree at '${worktree.path}'`,
        )
      if (worktree?.conflicts?.size && mode === "soft")
        return failed("fatal: Cannot do a soft reset in the middle of a merge.")
      const before = snapshotRefs(repo)
      moveBranch(repo, branch, sha)
      if (worktree)
        replaceCheckout(worktree, repo.commits.get(sha)!.files, mode)
      return completed(
        repo,
        before,
        `${worktree ? "Reset" : "Moved"} ${branch} to ${sha.slice(0, 8)}.`,
      )
    },
    undo_ref_updates: ({ repoPath, updates }) => {
      worktreeAt(repo, repoPath)
      const refs = snapshotRefs(repo)
      const checked = new Map<string, Worktree>()
      for (const { reference, before, after } of updates) {
        const worktree = worktreeOn(repo, reference)
        if (worktree) {
          checkCleanBranch(repo, refName(reference))
          if (!before)
            throw new Error(
              `${refName(reference)} is checked out at ${worktree.path}.`,
            )
          checked.set(reference, worktree)
        }
        const current = refs.get(reference)
        if (after && after !== current) {
          throw new Error(`Ref ${reference} changed. Refresh and try again.`)
        }
        if (before && !repo.objects.has(before))
          throw new Error(`Could not restore ${reference}.`)
      }
      for (const { reference, before } of updates) {
        const target = repo.refs.get(reference)
        const ref = target?.startsWith("refs/") ? target : reference
        if (before) repo.refs.set(ref, before)
        else repo.refs.delete(ref)
        const worktree = checked.get(reference)
        if (worktree)
          replaceCheckout(
            worktree,
            repo.commits.get(peel(repo, ref))!.files,
            "hard",
          )
      }
      const removed = updates.find(
        ({ reference, before }) => reference === repo.defaultBranch && !before,
      )
      const restored = updates.filter(({ after }) => !after)
      if (
        removed &&
        restored.length === 1 &&
        restored[0].before === removed.after
      )
        repo.defaultBranch = restored[0].reference
      return null
    },
  } satisfies DemoHandlers
}
