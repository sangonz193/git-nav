import type { DemoHandlers } from "./handlers"
import type { CommandArgs } from "@workspace/app/lib/ipc"
import type { CleanupCandidate } from "@workspace/app/lib/generated/CleanupCandidate"
import type { CleanupReason } from "@workspace/app/lib/generated/CleanupReason"
import type { BranchCleanup } from "@workspace/app/lib/generated/BranchCleanup"
import type { FastForwardCandidate } from "@workspace/app/lib/generated/FastForwardCandidate"
import type { BranchFastForward } from "@workspace/app/lib/generated/BranchFastForward"
import {
  hasTrackedEdits,
  moveBranch,
  untrackedCheckoutError,
} from "./branch-history"
import {
  commonAncestor,
  peel,
  primaryRef,
  reachable,
  resolve,
  tryResolve,
} from "./history"
import { completed, snapshotRefs } from "./mutations"
import { worktreeOn } from "./refs-writes"
import { commitRange, patchIdentity } from "./replay"
import { refName, worktreeAt, type Repository } from "./repository"

type CleanupArgs = CommandArgs<"preview_cleanup_candidates">

function localName(ref: string) {
  return ref.startsWith("refs/remotes/") ?
      ref.split("/").slice(3).join("/")
    : refName(ref)
}

function detected(repo: Repository) {
  return (
    repo.refs.get("refs/remotes/origin/HEAD") ??
    ["refs/heads/main", "refs/heads/master"].find((ref) =>
      repo.refs.has(ref),
    ) ??
    "HEAD"
  )
}

export function cleanupHandlers(repo: Repository) {
  function primary(repoPath: string) {
    const ref = primaryRef(repo)
    if (repo.defaultBranch && !repo.refs.has(ref))
      throw new Error(`Default branch ${refName(ref)} no longer exists.`)
    return { ref, sha: resolve(repo, repoPath, ref) }
  }

  function squashRef(repoPath: string, remote: boolean) {
    const { ref, sha } = primary(repoPath)
    const name = localName(ref)
    const local = `refs/heads/${name}`
    return (
        !remote &&
          ref.startsWith("refs/remotes/") &&
          repo.upstreams.get(name) === ref &&
          reachable(repo, [peel(repo, local)]).has(sha)
      ) ?
        local
      : ref
  }

  function squashEdges(repoPath: string, remote: boolean) {
    const ref = squashRef(repoPath, remote)
    if (remote && !ref.startsWith("refs/remotes/")) return []
    const head = resolve(repo, repoPath, ref)
    const main = reachable(repo, [head])
    const namespace = remote ? "refs/remotes/" : "refs/heads/"
    const tips = new Set(
      [...repo.refs.keys()]
        .filter((ref) => ref.startsWith(namespace))
        .sort()
        .map((ref) => peel(repo, ref)),
    )
    const inferred = new Map<string, string>()
    for (const tip of tips) {
      if (main.has(tip)) continue
      const base = commonAncestor(repo, tip, head)
      if (!base) continue
      const candidates = commitRange(repo, base, head).filter(
        (sha) => repo.commits.get(sha)!.parents.length === 1,
      )
      const files = repo.commits.get(tip)!.files
      const tree = repo.storeTree(files)
      const exact = candidates.find(
        (candidate) =>
          repo.storeTree(repo.commits.get(candidate)!.files) === tree,
      )
      if (exact) {
        inferred.set(tip, exact)
        continue
      }
      const patch = patchIdentity(repo, repo.commits.get(base)!.files, files)
      if (patch === "[]") continue
      const equivalent = candidates.find((sha) => {
        const commit = repo.commits.get(sha)!
        return (
          patchIdentity(
            repo,
            repo.commits.get(commit.parents[0])!.files,
            commit.files,
          ) === patch
        )
      })
      if (equivalent) inferred.set(tip, equivalent)
    }
    return [...inferred]
  }

  function replacedDefaults() {
    const current = detected(repo)
    if (
      !repo.defaultBranch ||
      repo.defaultBranch === current ||
      repo.upstreams.get(localName(current)) === repo.defaultBranch
    )
      return []
    return [
      localName(current),
      ...[...repo.upstreams]
        .filter(([, upstream]) => upstream === current)
        .map(([branch]) => branch),
    ]
  }

  function preview({ repoPath, options }: CleanupArgs) {
    const ref = primaryRef(repo)
    const ancestry =
      options.deleteMergedBranches ?
        reachable(repo, [primary(repoPath).sha])
      : new Set<string>()
    const localSquash = new Map(
      options.deleteSquashMergedBranches ? squashEdges(repoPath, false) : [],
    )
    const remoteSquash = new Map(
      options.deleteSquashMergedBranches && options.includeRemoteBranches ?
        squashEdges(repoPath, true)
      : [],
    )
    const provider = [...repo.remotes.values()].some((url) =>
      /github\.com[:/]/.test(url),
    )
    if (options.deleteMergedPullRequestBranches && !provider)
      throw new Error("Only GitHub remotes are supported.")
    const prHeads = new Set(
      options.deleteMergedPullRequestBranches ?
        repo.pullRequests
          .filter((pr) => pr.state === "merged")
          .map((pr) => pr.headSha)
      : [],
    )
    const protectedBranches = new Set([
      "main",
      "master",
      localName(ref),
      localName(detected(repo)),
      ...replacedDefaults(),
    ])
    const checked = new Set(
      [...repo.worktrees.values()].map((worktree) => worktree.head),
    )
    const inUse = new Set(
      [...checked].map((ref) => repo.upstreams.get(refName(ref))),
    )
    return [...repo.refs.keys()].sort().flatMap((reference) => {
      const remote = reference.startsWith("refs/remotes/")
      if (
        !reference.startsWith("refs/heads/") &&
        !(remote && options.includeRemoteBranches)
      )
        return []
      const hash = repo.refs.get(reference)!
      if (
        hash.startsWith("refs/") ||
        protectedBranches.has(localName(reference)) ||
        (remote ? inUse.has(reference) : checked.has(reference))
      )
        return []
      const reasons: CleanupReason[] = []
      if (prHeads.has(hash)) reasons.push("squashMergedPullRequest")
      if (ancestry.has(hash) && (!remote || ref.startsWith("refs/remotes/")))
        reasons.push("mergedIntoDefaultBranch")
      if ((remote ? remoteSquash : localSquash).has(hash))
        reasons.push("squashedIntoDefaultBranch")
      return reasons.length ?
          [
            {
              reference,
              branch: refName(reference),
              reasons,
              missingWorktrees: [],
            } satisfies CleanupCandidate,
          ]
        : []
    })
  }

  function previewForward({ repoPath, options }: CleanupArgs) {
    const { ref, sha } = primary(repoPath)
    const current = worktreeAt(repo, repoPath).head
    const target = ref === "HEAD" ? current : ref
    let excluded
    try {
      excluded = preview({
        repoPath,
        options: { ...options, includeRemoteBranches: false },
      })
    } catch (error) {
      if (
        !options.deleteMergedPullRequestBranches ||
        !(error instanceof Error) ||
        error.message !== "Only GitHub remotes are supported."
      )
        throw error
      excluded = preview({
        repoPath,
        options: {
          ...options,
          deleteMergedPullRequestBranches: false,
          includeRemoteBranches: false,
        },
      })
    }
    const blocked = new Set([
      ...replacedDefaults(),
      ...excluded.map(({ branch }) => branch),
    ])
    const ancestors = reachable(repo, [sha])
    const candidates = [...repo.refs.keys()].sort().flatMap((reference) => {
      const branch = refName(reference)
      const tip = repo.refs.get(reference)!
      if (
        !reference.startsWith("refs/heads/") ||
        reference === target ||
        tip === sha ||
        !ancestors.has(tip) ||
        blocked.has(branch)
      )
        return []
      const worktree = worktreeOn(repo, reference)
      return [
        {
          branch,
          worktree: worktree?.path ?? null,
          blocker:
            worktree && hasTrackedEdits(repo, worktree) ?
              "uncommitted changes"
            : null,
        } satisfies FastForwardCandidate,
      ]
    })
    return { target, sha, candidates }
  }

  return {
    inferred_squash_merge_edges: ({ repoPath }) => {
      if (!tryResolve(repo, repoPath, primaryRef(repo))) return []
      const edges = squashEdges(repoPath, false)
      const reachableFromDefault = reachable(repo, [
        resolve(repo, repoPath, squashRef(repoPath, false)),
      ])
      const refs = new Set(
        [...repo.refs.keys()]
          .filter((ref) => /^refs\/(heads|remotes)\//.test(ref))
          .map((ref) => peel(repo, ref)),
      )
      for (const pr of repo.pullRequests) {
        if (
          pr.state === "merged" &&
          pr.mergeCommitSha &&
          refs.has(pr.headSha) &&
          !reachableFromDefault.has(pr.headSha) &&
          reachableFromDefault.has(pr.mergeCommitSha)
        ) {
          if (
            !edges.some(
              ([source, target]) =>
                source === pr.headSha && target === pr.mergeCommitSha,
            )
          )
            edges.push([pr.headSha, pr.mergeCommitSha])
        }
      }
      return edges
    },
    squashed_branch_candidates: ({ repoPath }) =>
      preview({
        repoPath,
        options: {
          deleteMergedPullRequestBranches: true,
          deleteMergedBranches: false,
          deleteSquashMergedBranches: false,
          includeRemoteBranches: false,
        },
      }).map(({ branch }) => branch),
    preview_cleanup_candidates: preview,
    delete_squashed_branches: ({ references, ...args }) => {
      const candidates = preview(args).filter(({ reference }) =>
        references.includes(reference),
      )
      const deleted: string[] = []
      const failed: string[] = []
      for (const { branch, reference } of candidates) {
        if (reference.startsWith("refs/remotes/")) {
          const remote = reference.split("/")[2]
          const remoteRefs = repo.remoteRefs.get(remote)
          const destination = `refs/heads/${localName(reference)}`
          const live = remoteRefs?.get(destination)
          if (!remoteRefs || (live && live !== repo.refs.get(reference))) {
            failed.push(branch)
            continue
          }
          remoteRefs.delete(destination)
        } else {
          repo.upstreams.delete(branch)
        }
        repo.deleteRef(reference)
        deleted.push(branch)
      }
      return {
        candidates: candidates.map(({ branch }) => branch),
        deleted,
        failed,
      } satisfies BranchCleanup
    },
    preview_fast_forward_candidates: (args) => {
      const { target, candidates } = previewForward(args)
      return { target, candidates }
    },
    fast_forward_merged_branches: ({ target, branches, ...args }) => {
      const current = previewForward(args)
      if (target !== current.target)
        throw new Error(
          "The default branch changed. Reopen the fast-forward preview.",
        )
      const before = snapshotRefs(repo)
      const moved: string[] = []
      const failed: BranchFastForward["failed"] = []
      const tree = repo.commits.get(current.sha)!.files
      for (const { branch, blocker } of current.candidates) {
        if (blocker || !branches.includes(branch)) continue
        const worktree = worktreeOn(repo, `refs/heads/${branch}`)
        const message = untrackedCheckoutError(worktree, tree)
        if (message) {
          failed.push({ branch, message })
          continue
        }
        moveBranch(repo, branch, current.sha, worktree)
        moved.push(branch)
      }
      return {
        target: target === current.sha ? target.slice(0, 8) : refName(target),
        moved,
        failed,
        updates: completed(repo, before, "").updates,
      } satisfies BranchFastForward
    },
  } satisfies DemoHandlers
}
