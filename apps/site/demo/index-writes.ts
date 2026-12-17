import type { CommandArgs } from "@workspace/ipc/commands"
import type { DemoHandlers } from "./handlers"
import { peel } from "./history"
import {
  attachedBranch,
  cleanMessage,
  completed,
  failed,
  headFiles,
  nextIdentity,
  setHead,
  snapshotRefs,
} from "./mutations"
import { subject, worktreeAt, type Repository } from "./repository"
import { indexFingerprint } from "./worktrees"

type Paths = CommandArgs<"stage_files">

export function indexHandlers(repo: Repository) {
  function updateIndex({ repoPath, paths }: Paths, stage: boolean) {
    const worktree = worktreeAt(repo, repoPath)
    const source = stage ? worktree.files : headFiles(repo, worktree)
    const available = [
      ...new Set([
        ...worktree.index.keys(),
        ...source.keys(),
        ...(worktree.conflicts?.keys() ?? []),
      ]),
    ]
    const selected = new Set<string>()
    for (const input of paths) {
      const path = input.replace(/^\.\//, "").replace(/\/$/, "")
      const matches = available.filter(
        (file) => path === "." || file === path || file.startsWith(`${path}/`),
      )
      if (stage && !matches.length)
        throw new Error(`fatal: pathspec '${input}' did not match any files`)
      for (const match of matches) selected.add(match)
    }
    for (const path of selected) {
      worktree.conflicts?.delete(path)
      const value = source.get(path)
      if (value) worktree.index.set(path, value)
      else worktree.index.delete(path)
    }
    return null
  }

  return {
    stage_files: (args) => updateIndex(args, true),
    unstage_files: (args) => updateIndex(args, false),
    commit_changes: (args) => {
      const worktree = worktreeAt(repo, args.repoPath)
      const head = peel(repo, worktree.head)
      const current = repo.commits.get(head)
      const branch = attachedBranch(worktree)
      const expected = indexFingerprint(worktree.index, worktree.conflicts)
      if (
        (current ? head : null) !== (args.headSha ?? null) ||
        branch !== (args.branch ?? null) ||
        expected !== args.indexFingerprint
      ) {
        throw new Error("The working tree changed. Refresh and try again.")
      }
      if (worktree.conflicts?.size)
        return failed(
          "error: Committing is not possible because you have unmerged files.",
        )
      const message = cleanMessage(args.message)
      if (!message)
        return failed("Aborting commit due to empty commit message.")
      if (args.amend && !current)
        return failed("fatal: You have nothing to amend.")
      const files = new Map(worktree.index)
      if (
        !args.amend &&
        repo.storeTree(files) === repo.storeTree(headFiles(repo, worktree))
      ) {
        const output = branch ? `On branch ${branch}` : "HEAD detached"
        return failed(`${output}\nnothing to commit, working tree clean`)
      }
      const before = snapshotRefs(repo)
      const committer = nextIdentity(repo)
      const author = args.amend && current ? current.author : committer
      const sha = repo.storeCommit({
        files,
        committer,
        author,
        message: `${message}\n`,
        parents:
          args.amend ? current!.parents
          : current ? [head]
          : [],
      })
      setHead(repo, worktree, sha)
      return completed(
        repo,
        before,
        `${args.amend ? "Amended" : "Committed"} ${sha.slice(0, 7)} ${subject(message)}.`,
      )
    },
  } satisfies DemoHandlers
}
