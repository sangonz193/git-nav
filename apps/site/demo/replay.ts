import type { CommandArgs } from "@workspace/app/lib/ipc"
import type { DemoHandlers } from "./handlers"
import { structuredPatch } from "diff"
import type { ConflictPrediction } from "@workspace/app/lib/generated/ConflictPrediction"
import {
  checkCleanBranch,
  moveBranch,
  untrackedCheckoutError,
} from "./branch-history"
import { decodeText } from "./changes"
import { reachable, resolve } from "./history"
import {
  completed,
  failed,
  nextIdentity,
  sameEntry,
  snapshotRefs,
} from "./mutations"
import { refName, subject, type Files, type Repository } from "./repository"
import { mergeTrees } from "./tree-merge"

export function commitRange(repo: Repository, base: string, tip: string) {
  const excluded = reachable(repo, [base])
  const range = [...reachable(repo, [tip])].filter((sha) => !excluded.has(sha))
  const children = new Map(range.map((sha) => [sha, 0]))
  for (const sha of range) {
    for (const parent of repo.commits.get(sha)!.parents) {
      const count = children.get(parent)
      if (count !== undefined) children.set(parent, count + 1)
    }
  }

  const pending = range.filter((sha) => children.get(sha) === 0)
  const ordered: string[] = []
  while (pending.length) {
    const sha = pending.pop()!
    ordered.push(sha)
    for (const parent of repo.commits.get(sha)!.parents) {
      const count = children.get(parent)
      if (count === undefined) continue
      children.set(parent, count - 1)
      if (count === 1) pending.push(parent)
    }
  }
  return ordered
}

export function patchIdentity(repo: Repository, before: Files, after: Files) {
  return JSON.stringify(
    [...new Set([...before.keys(), ...after.keys()])].sort().flatMap((path) => {
      const first = before.get(path)
      const second = after.get(path)
      if (sameEntry(first, second)) return []
      const a = first ? repo.objects.get(first.oid)!.bytes : new Uint8Array()
      const b = second ? repo.objects.get(second.oid)!.bytes : new Uint8Array()
      const contents =
        a.includes(0) || b.includes(0) ?
          [first?.oid, second?.oid]
        : structuredPatch(
            "",
            "",
            decodeText.decode(a),
            decodeText.decode(b),
            undefined,
            undefined,
            { context: 3 },
          ).hunks.map(({ lines }) =>
            lines.map((line) => line.replace(/\s/g, "")),
          )
      return [[path, first?.mode, second?.mode, contents]]
    }),
  )
}

type RebaseArgs = CommandArgs<"rebase_onto">
type RangeArgs = Pick<CommandArgs<"revert_range">, "repoPath" | "base" | "tip">
type ReplayMode = "rebase" | "cherry-pick" | "revert"

export function replayHandlers(repo: Repository) {
  function rebaseCommits(upstream: string, tip: string) {
    const patches = new Set(
      commitRange(repo, tip, upstream).flatMap((sha) => {
        const commit = repo.commits.get(sha)!
        const parent = repo.commits.get(commit.parents[0])
        return commit.parents.length === 1 && parent ?
            [patchIdentity(repo, parent.files, commit.files)]
          : []
      }),
    )
    return commitRange(repo, upstream, tip)
      .filter((sha) => {
        const commit = repo.commits.get(sha)!
        const parent = repo.commits.get(commit.parents[0])
        return (
          commit.parents.length < 2 &&
          (!parent ||
            !patches.has(patchIdentity(repo, parent.files, commit.files)))
        )
      })
      .reverse()
  }

  function walk(start: string, commits: string[], mode: ReplayMode) {
    const steps: { sha: string; files: Files }[] = []
    let files = repo.commits.get(start)!.files
    for (const sha of commits) {
      const commit = repo.commits.get(sha)!
      const title = subject(commit.message)
      const parent = repo.commits.get(commit.parents[0])
      if (commit.parents.length > 1 || !parent) {
        const reason =
          !parent ?
            `${mode === "rebase" ? sha : sha.slice(0, 8)} has no parent to ${mode === "revert" ? "undo" : "replay"} against.`
          : `${sha.slice(0, 8)} is a merge commit, and ${mode === "revert" ? "reverting" : "cherry-picking"} one needs a mainline to keep.`
        return {
          steps,
          prediction: {
            outcome: "unknown",
            reason,
          } satisfies ConflictPrediction,
        }
      }
      const reverse = mode === "revert"
      const result = mergeTrees(
        repo,
        reverse ? commit.files : parent.files,
        files,
        reverse ? parent.files : commit.files,
        ["HEAD", title],
      )
      if (result.conflicts.size) {
        return {
          steps,
          prediction: {
            outcome: "conflicts",
            commit: sha,
            subject: title,
            files: [...result.conflicts.keys()],
          } satisfies ConflictPrediction,
        }
      }
      if (repo.storeTree(files) === repo.storeTree(result.files)) {
        if (mode !== "rebase")
          return {
            steps,
            prediction: {
              outcome: "empty",
              commit: sha,
              subject: title,
            } satisfies ConflictPrediction,
          }
        if (repo.storeTree(commit.files) !== repo.storeTree(parent.files))
          continue
      }
      files = result.files
      steps.push({ sha, files })
    }
    return {
      steps,
      prediction: { outcome: "clean" } satisfies ConflictPrediction,
    }
  }

  function apply(
    repoPath: string,
    mode: ReplayMode,
    into: string,
    start: string,
    commits: string[],
    summary: string,
  ) {
    resolve(repo, repoPath, `refs/heads/${into}`)
    const worktree = checkCleanBranch(repo, into)
    if (mode !== "rebase" && !commits.length)
      return failed(`error: empty commit set passed\nfatal: ${mode} failed`)
    if (mode === "rebase") {
      const collision = untrackedCheckoutError(
        worktree,
        repo.commits.get(start)!.files,
        "checkout",
      )
      if (collision) return failed(`${collision}\nerror: could not detach HEAD`)
    }
    const plan = walk(start, commits, mode)
    for (const { files } of plan.steps) {
      const collision = untrackedCheckoutError(worktree, files)
      if (collision)
        return failed(
          mode === "rebase" ? collision : `${collision}\nfatal: ${mode} failed`,
        )
    }
    const prediction = plan.prediction
    if (prediction.outcome === "conflicts") {
      const short = prediction.commit.slice(0, 7)
      const message =
        mode === "rebase" ?
          `error: could not apply ${short}... ${prediction.subject}\nCould not apply ${short}... # ${prediction.subject}`
        : `error: could not ${mode === "revert" ? "revert" : "apply"} ${short}... ${prediction.subject}`
      return failed(message, prediction.files)
    }
    if (prediction.outcome === "empty")
      return failed(
        `The previous ${mode} is now empty, possibly due to conflict resolution.`,
      )
    if (prediction.outcome === "unknown") return failed(prediction.reason)

    const before = snapshotRefs(repo)
    let head = start
    let identity: ReturnType<typeof nextIdentity> | undefined
    for (const step of plan.steps) {
      const original = repo.commits.get(step.sha)!
      if (mode === "rebase" && original.parents[0] === head) {
        head = step.sha
        continue
      }
      identity ??= nextIdentity(repo)
      const title = subject(original.message)
      const revertTitle =
        title.startsWith('Revert "') ?
          `Reapply ${title.slice(7)}`
        : `Revert "${title}"`
      const message =
        mode === "revert" ?
          `${revertTitle}\n\nThis reverts commit ${step.sha}.\n`
        : original.message
      head = repo.storeCommit({
        parents: [head],
        files: step.files,
        committer: identity,
        author: mode === "revert" ? identity : original.author,
        message,
      })
    }
    moveBranch(repo, into, head, worktree)
    return completed(repo, before, summary)
  }

  function range({ repoPath, base, tip }: RangeArgs, mode: ReplayMode) {
    const commits = commitRange(
      repo,
      resolve(repo, repoPath, base),
      resolve(repo, repoPath, tip),
    )
    return mode === "revert" ? commits : commits.reverse()
  }

  function rebasePlan({ repoPath, onto, upstream, branch }: RebaseArgs) {
    const head = resolve(repo, repoPath, onto)
    const base = resolve(repo, repoPath, upstream)
    const tip = resolve(repo, repoPath, branch)
    return { head, commits: rebaseCommits(base, tip) }
  }

  return {
    rebase_onto: (args) => {
      const { repoPath, branch, onto } = args
      const { head, commits } = rebasePlan({
        ...args,
        branch: `refs/heads/${branch}`,
      })
      return apply(
        repoPath,
        "rebase",
        branch,
        head,
        commits,
        `Rebased ${branch} onto ${refName(onto)}.`,
      )
    },
    cherry_pick_range: (args) => {
      const { repoPath, into, base, tip } = args
      const start = resolve(repo, repoPath, `refs/heads/${into}`)
      return apply(
        repoPath,
        "cherry-pick",
        into,
        start,
        range(args, "cherry-pick"),
        `Cherry-picked ${base}..${tip} onto ${into}.`,
      )
    },
    revert_range: (args) => {
      const { repoPath, into, base, tip } = args
      const start = resolve(repo, repoPath, `refs/heads/${into}`)
      return apply(
        repoPath,
        "revert",
        into,
        start,
        range(args, "revert"),
        `Reverted ${base}..${tip} on ${into}.`,
      )
    },
    predict_rebase_conflicts: (args) => {
      const { head, commits } = rebasePlan(args)
      return walk(head, commits, "rebase").prediction
    },
    predict_cherry_pick_conflicts: (args) =>
      walk(
        resolve(repo, args.repoPath, args.onto),
        range(args, "cherry-pick"),
        "cherry-pick",
      ).prediction,
    predict_revert_conflicts: (args) =>
      walk(
        resolve(repo, args.repoPath, args.onto),
        range(args, "revert"),
        "revert",
      ).prediction,
  } satisfies DemoHandlers
}
