import type { DemoHandlers } from "./handlers"
import { peel, reachable } from "./history"
import { completed, failed, snapshotRefs } from "./mutations"
import { pushFailed, pushRejected } from "./push-errors"
import { switchFiles, worktreeOn } from "./refs-writes"
import { refName, worktreeAt, type Repository } from "./repository"

function receiveCommits(repo: Repository, tips: string[]) {
  for (const sha of reachable(repo, tips)) repo.unfetchedCommits.delete(sha)
}

export function fetchRemotes(repo: Repository) {
  for (const [remote, refs] of repo.remoteRefs) {
    receiveCommits(repo, [...refs.values()])
    const prefix = `refs/remotes/${remote}/`
    for (const ref of repo.refs.keys()) {
      if (!ref.startsWith(prefix) || ref === `${prefix}HEAD`) continue
      if (!refs.has(`refs/heads/${ref.slice(prefix.length)}`))
        repo.deleteRef(ref)
    }
    for (const [ref, sha] of refs) {
      if (ref.startsWith("refs/heads/"))
        repo.refs.set(prefix + refName(ref), sha)
    }
    if (refs.has("refs/heads/main"))
      repo.refs.set(`${prefix}HEAD`, `${prefix}main`)
  }
}

function currentBranchDeletion(url: string, ref: string) {
  const remote = [
    "error: By default, deleting the current branch is denied, because the next",
    "'git clone' won't result in any file checked out, causing confusion.",
    "",
    "You can set 'receive.denyDeleteCurrent' configuration variable to",
    "'warn' or 'ignore' in the remote repository to allow deleting the",
    "current branch, with or without a warning message.",
    "",
    "To squelch this message, you can set it to 'refuse'.",
    `error: refusing to delete the current branch: ${ref}`,
  ].map((line) => `remote: ${line}${line ? "        " : ""}`)
  return failed(
    [
      ...remote,
      `To ${url}`,
      ` ! [remote rejected] ${refName(ref)} (deletion of the current branch prohibited)`,
      `error: failed to push some refs to '${url}'`,
    ].join("\n"),
  )
}

export function remoteWriteHandlers(repo: Repository) {
  return {
    push_ref: ({ repoPath, reference, options }) => {
      const worktree = worktreeAt(repo, repoPath)
      const { remote } = options
      const url = repo.remotes.get(remote) ?? remote
      const refs = repo.remoteRefs.get(remote)
      const names = [
        reference,
        `refs/heads/${reference}`,
        `refs/tags/${reference}`,
      ]
      const source = names.find((ref) => repo.refs.has(ref))
      if (!options.delete && !source) {
        return pushFailed(
          url,
          `error: src refspec ${reference} does not match any`,
        )
      }
      if (!refs) {
        return failed(
          `fatal: '${url}' does not appear to be a git repository\nfatal: Could not read from remote repository.\nPlease make sure you have the correct access rights\nand the repository exists.`,
        )
      }
      const destination =
        (options.delete ? names.find((ref) => refs.has(ref)) : source) ??
        (reference.startsWith("refs/") ? reference : `refs/heads/${reference}`)
      const branch =
        destination.startsWith("refs/heads/") ? refName(destination) : null
      const tracking = branch ? `refs/remotes/${remote}/${branch}` : null
      const onRemote = refs.get(destination)
      if (options.delete && !onRemote && !reference.startsWith("refs/")) {
        return pushFailed(
          url,
          `error: unable to delete '${reference}': remote ref does not exist`,
        )
      }
      const sha = !options.delete && source ? repo.refs.get(source) : undefined
      const reject = (reason: Parameters<typeof pushRejected>[2]) =>
        pushRejected(
          url,
          destination,
          reason,
          worktree.head === destination,
          options.delete,
        )
      if (sha !== onRemote) {
        if (options.force) {
          const seen = tracking ? repo.refs.get(tracking) : undefined
          if (onRemote !== seen) return reject("stale info")
          if (
            sha &&
            onRemote &&
            !reachable(repo, [
              sha,
              ...(repo.previousTips.get(destination) ?? []),
            ]).has(onRemote)
          ) {
            return reject("remote ref updated since checkout")
          }
        } else if (sha && onRemote) {
          if (!branch) return reject("already exists")
          if (
            repo.unfetchedCommits.has(onRemote) ||
            !repo.commits.has(onRemote)
          ) {
            return reject("fetch first")
          }
          if (!reachable(repo, [sha]).has(onRemote))
            return reject("non-fast-forward")
        }
      }
      if (!sha) {
        if (tracking === repo.refs.get(`refs/remotes/${remote}/HEAD`))
          return currentBranchDeletion(url, destination)
        refs.delete(destination)
        if (tracking) repo.deleteRef(tracking)
        return {
          outcome: "completed" as const,
          summary: `Deleted ${refName(reference)} from ${remote}.`,
          updates: [],
        }
      }
      refs.set(destination, sha)
      if (tracking) {
        repo.refs.set(tracking, sha)
        if (options.setUpstream) repo.upstreams.set(branch!, tracking)
      }
      return {
        outcome: "completed" as const,
        summary: `Pushed ${reference.replace(/^refs\/heads\//, "")} to ${remote}.`,
        updates: [],
      }
    },
    pull_branch: ({ repoPath, branch }) => {
      worktreeAt(repo, repoPath)
      const upstream = repo.upstreams.get(branch)
      if (!upstream) throw new Error(`${branch} has no upstream branch.`)
      const remote =
        upstream.startsWith("refs/remotes/") ? upstream.split("/")[2] : null
      const destination =
        remote ?
          upstream.replace(/^refs\/remotes\/[^/]+\//, "refs/heads/")
        : upstream
      const sha =
        remote ?
          repo.remoteRefs.get(remote)?.get(destination)
        : repo.refs.get(destination)
      if (!sha) return failed(`fatal: couldn't find remote ref ${destination}`)
      const before = snapshotRefs(repo)
      if (remote) {
        receiveCommits(repo, [sha])
        repo.refs.set(upstream, sha)
      }
      const ref = `refs/heads/${branch}`
      const head = peel(repo, ref)
      const worktree = worktreeOn(repo, ref)
      if (worktree?.conflicts?.size)
        return failed(
          "error: Merging is not possible because you have unmerged files.\nhint: Fix them up in the work tree, and then use 'git add/rm <file>'\nhint: as appropriate to mark resolution and make a commit.\nfatal: Exiting because of an unresolved conflict.",
        )
      const summary = `Fast-forwarded ${branch} to ${refName(upstream)}.`
      if (worktree && reachable(repo, [head]).has(sha))
        return completed(repo, before, summary)
      if (!reachable(repo, [sha]).has(head)) {
        return failed(
          worktree ?
            "fatal: Not possible to fast-forward, aborting."
          : `Rejected non-fast-forward update of ${branch}.`,
        )
      }
      const target = repo.commits.get(sha)!.files
      if (worktree) {
        const result = switchFiles(repo, worktree, target)
        if (result)
          return failed(
            result.message
              .replace("by checkout", "by merge")
              .replace("before you switch branches", "before you merge"),
          )
      }
      repo.setRefTip(ref, sha)
      return completed(repo, before, summary)
    },
  } satisfies DemoHandlers
}
