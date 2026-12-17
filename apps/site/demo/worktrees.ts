import type { DemoHandlers } from "./handlers"
import type { BranchSync } from "@workspace/app/lib/generated/BranchSync"
import type { BranchOperability } from "@workspace/app/lib/generated/BranchOperability"
import type { RepositoryState } from "@workspace/app/lib/generated/RepositoryState"
import type { WorkingTree } from "@workspace/app/lib/generated/WorkingTree"
import type { WorktreeStatus } from "@workspace/app/lib/generated/WorktreeStatus"
import { differences, trackedFiles, untrackedFiles } from "./changes"
import { fingerprint } from "./fingerprint"
import { historyHandlers, peel, primaryRef } from "./history"
import { attachedBranch, headFiles } from "./mutations"
import {
  refName,
  worktreeAt,
  type Files,
  type Repository,
  type Worktree,
} from "./repository"

function indexRecords(index: Files, conflicts?: Worktree["conflicts"]) {
  return [...new Set([...index.keys(), ...(conflicts?.keys() ?? [])])]
    .sort()
    .flatMap((path) => {
      const conflict = conflicts?.get(path)
      const entries =
        conflict ?
          [undefined, conflict.base, conflict.ours, conflict.theirs]
        : [index.get(path)]
      return entries.flatMap((entry, stage) =>
        entry ? [`${entry.mode} ${entry.oid} ${stage}\t${path}\0`] : [],
      )
    })
    .join("")
}

export function indexFingerprint(
  index: Files,
  conflicts?: Worktree["conflicts"],
) {
  return fingerprint(indexRecords(index, conflicts))
}

export function worktreeHandlers(repo: Repository) {
  const branches = () =>
    [...repo.refs.keys()].filter((ref) => ref.startsWith("refs/heads/")).sort()
  const { ref_divergence } = historyHandlers(repo)
  function changes(worktree: Worktree) {
    const withoutConflicts = (files: Files) =>
      new Map([...files].filter(([path]) => !worktree.conflicts?.has(path)))
    const working = withoutConflicts(worktree.files)
    return {
      staged: differences(
        repo,
        withoutConflicts(headFiles(repo, worktree)),
        worktree.index,
      ),
      unstaged: differences(
        repo,
        worktree.index,
        trackedFiles(worktree.index, working),
        { worktreeIndex: worktree.index },
      ),
      untracked: untrackedFiles(repo, worktree.index, working),
    }
  }
  function isDirty(worktree: Worktree) {
    const { staged, unstaged } = changes(worktree)
    return (
      Boolean(worktree.conflicts?.size) ||
      staged.length > 0 ||
      unstaged.length > 0
    )
  }

  return {
    working_tree: ({ repoPath }) => {
      const worktree = worktreeAt(repo, repoPath)
      const headSha = peel(repo, worktree.head)
      const { staged, unstaged, untracked } = changes(worktree)
      return {
        branch: attachedBranch(worktree),
        headSha: repo.commits.has(headSha) ? headSha : null,
        headMessage: repo.commits.get(headSha)?.message.trim() || null,
        indexFingerprint: indexFingerprint(worktree.index, worktree.conflicts),
        pendingOperation: null,
        conflicted: [...(worktree.conflicts?.keys() ?? [])].sort(),
        staged,
        unstaged: [...unstaged, ...untracked],
      } satisfies WorkingTree
    },
    working_tree_fingerprint: ({ repoPath }) => {
      const worktree = worktreeAt(repo, repoPath)
      return fingerprint(
        worktree.head,
        peel(repo, worktree.head),
        indexRecords(worktree.index, worktree.conflicts),
        indexRecords(worktree.files),
      )
    },
    repository_fingerprint: ({ repoPath }) => {
      const worktree = worktreeAt(repo, repoPath)
      let refs = `${peel(repo, worktree.head)} HEAD\n`
      for (const ref of [...repo.refs.keys()].sort()) {
        const value = repo.refs.get(ref)!
        refs += `${repo.refs.get(value) ?? value} ${ref}\n`
      }
      const upstreams = branches()
        .map((ref) => `${ref}\0${repo.upstreams.get(refName(ref)) ?? ""}\n`)
        .join("")
      const extraRevisions = new Set([
        ...[...repo.worktrees.values()].map(({ head }) => peel(repo, head)),
        ...repo.stashes.flatMap(({ base }) => (base ? [base] : [])),
      ])
      return fingerprint(
        refs,
        attachedBranch(worktree) ? `${worktree.head}\n` : "",
        upstreams,
        repo.defaultBranch ?? "",
        [...extraRevisions].sort().join("\n"),
      )
    },
    repository_state: ({ repoPath }) => {
      const worktree = worktreeAt(repo, repoPath)
      const currentBranch = attachedBranch(worktree)
      const remotes = [...repo.remotes.keys()].sort()
      const head = peel(repo, worktree.head)
      const primary = primaryRef(repo)
      return {
        currentBranch,
        headSha: repo.commits.has(head) ? head : null,
        isDetached: currentBranch === null,
        isDirty: isDirty(worktree),
        pendingOperation: null,
        defaultBranch:
          (
            repo.commits.has(
              peel(repo, primary === "HEAD" ? worktree.head : primary),
            )
          ) ?
            primary
          : null,
        defaultBranchOverride: repo.defaultBranch,
        remote: remotes.includes("origin") ? "origin" : (remotes[0] ?? null),
        remotes,
      } satisfies RepositoryState
    },
    branch_operation_state: ({ repoPath, branch }) => {
      const current = worktreeAt(repo, repoPath)
      const ref = `refs/heads/${branch}`
      const sha = repo.refs.get(ref) ?? null
      const worktree = [...repo.worktrees.values()].find(
        ({ head }) => head === ref,
      )
      return {
        sha,
        exists: sha !== null,
        worktreePath: worktree?.path ?? null,
        isCurrentWorktree: worktree === current,
        isDirty: worktree ? isDirty(worktree) : false,
        pendingOperation: null,
      } satisfies BranchOperability
    },
    worktree_status: ({ repoPath, worktreePaths }) => {
      worktreeAt(repo, repoPath)
      return [...repo.worktrees.values()]
        .filter(({ path }) => !worktreePaths || worktreePaths.includes(path))
        .map((worktree) => {
          const { staged, unstaged, untracked } = changes(worktree)
          const branch = attachedBranch(worktree)
          const paths = new Set(
            [...staged, ...unstaged].map(
              ({ oldPath, newPath }) => newPath ?? oldPath,
            ),
          )
          const untrackedPaths = new Set(
            untracked.map(({ newPath }) => {
              const parts = newPath.split("/")
              const firstUntracked = parts.findIndex(
                (_, index) =>
                  ![...worktree.index.keys()].some((path) =>
                    path.startsWith(parts.slice(0, index + 1).join("/") + "/"),
                  ),
              )
              return parts.slice(0, firstUntracked + 1).join("/")
            }),
          )
          return {
            path: worktree.path,
            branch: branch ?? "Detached HEAD",
            head: peel(repo, worktree.head),
            isDetached: branch === null,
            changedFiles: paths.size + (worktree.conflicts?.size ?? 0),
            untrackedFiles: untrackedPaths.size,
            pendingOperation: null,
          } satisfies WorktreeStatus
        })
    },
    branch_sync: ({ repoPath }) => {
      worktreeAt(repo, repoPath)
      return branches().map((reference) => {
        const branch = refName(reference)
        const against = repo.upstreams.get(branch)
        const sync =
          against && repo.refs.has(against) ?
            ref_divergence({ repoPath, reference, against })
          : null
        return {
          branch,
          upstream: against ? refName(against) : null,
          ahead: sync?.aheadTotal ?? 0,
          behind: sync?.behindTotal ?? 0,
          isGone: Boolean(against && !sync),
        } satisfies BranchSync
      })
    },
  } satisfies DemoHandlers
}
