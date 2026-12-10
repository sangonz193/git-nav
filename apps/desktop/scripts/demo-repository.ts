import assert from "node:assert/strict"
import {
  chmodSync,
  cpSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, join } from "node:path"
import { peel } from "../src/demo/history"
import type { gitObject } from "../src/demo/objects"
import { refName, type Repository } from "../src/demo/repository"

export function inheritedGitEnvironment() {
  const local = Bun.spawnSync(["git", "rev-parse", "--local-env-vars"])
  assert(
    local.success,
    "Could not determine Git's repository-local environment variables.",
  )
  const env = { ...process.env }
  for (const name of local.stdout.toString().trim().split("\n"))
    delete env[name]
  for (const role of ["AUTHOR", "COMMITTER"]) {
    delete env[`GIT_${role}_NAME`]
    delete env[`GIT_${role}_EMAIL`]
  }
  return env
}

export function materialize(
  repo: Repository,
  root: string,
  gitEnv: Record<string, string>,
) {
  mkdirSync(root)
  const realPath = (path: string) => join(root, basename(path))
  const repoPath = realPath(repo.path)
  mkdirSync(repoPath)

  const env = { ...inheritedGitEnvironment(), ...gitEnv }
  function git(path: string, args: string[], stdin?: Uint8Array | string) {
    const result = Bun.spawnSync(["git", "-C", path, ...args], {
      env,
      stdin:
        typeof stdin === "string" ? new TextEncoder().encode(stdin) : stdin,
    })
    if (!result.success)
      throw new Error(`git ${args[0]}: ${result.stderr.toString().trim()}`)
    return result.stdout.toString().trimEnd()
  }

  git(repoPath, [
    "init",
    "--quiet",
    "--initial-branch=main",
    "--object-format=sha1",
  ])
  git(repoPath, ["config", "user.name", "Fieldnotes"])
  git(repoPath, ["config", "user.email", "dev@fieldnotes.example"])
  function writeObject(
    path: string,
    { type, oid, bytes }: ReturnType<typeof gitObject>,
  ) {
    assert.equal(
      git(path, ["hash-object", "-w", "-t", type, "--stdin"], bytes),
      oid,
      type,
    )
  }

  for (const object of repo.objects.values()) {
    if (!repo.unfetchedCommits.has(object.oid)) writeObject(repoPath, object)
  }
  for (const [remote, url] of repo.remotes)
    git(repoPath, ["remote", "add", remote, url])
  for (const [ref, target] of repo.refs) {
    if (ref === "refs/stash") continue
    git(repoPath, [
      target.startsWith("refs/") ? "symbolic-ref" : "update-ref",
      ref,
      target,
    ])
  }
  for (const [branch, upstream] of repo.upstreams) {
    git(repoPath, ["branch", "--set-upstream-to", refName(upstream), branch])
  }
  for (const stash of repo.stashes.toReversed()) {
    git(repoPath, [
      "stash",
      "store",
      "-m",
      `On ${stash.branch}: ${stash.message}`,
      stash.sha,
    ])
  }
  for (const worktree of repo.worktrees.values()) {
    const path = realPath(worktree.path)
    const head = peel(repo, worktree.head)
    if (path === repoPath) {
      git(path, ["reset", "--hard", "--quiet", head])
    } else {
      const revision =
        worktree.head.startsWith("refs/heads/") ?
          [refName(worktree.head)]
        : ["--detach", head]
      git(repoPath, ["worktree", "add", "--quiet", path, ...revision])
    }

    git(path, ["read-tree", "--empty"])
    const records = [...worktree.index]
      .map(([name, { mode, oid }]) => `${mode} ${oid}\t${name}\0`)
      .join("")
    git(path, ["update-index", "-z", "--index-info"], records)
    for (const name of repo.commits.get(head)!.files.keys()) {
      if (!worktree.files.has(name)) rmSync(join(path, name))
    }
    for (const [name, entry] of worktree.files) {
      const destination = join(path, name)
      const data = repo.objects.get(entry.oid)!.bytes
      mkdirSync(dirname(destination), { recursive: true })
      rmSync(destination, { force: true })
      if (entry.mode === "120000") {
        symlinkSync(new TextDecoder().decode(data), destination)
      } else {
        writeFileSync(destination, data)
        chmodSync(destination, entry.mode === "100755" ? 0o755 : 0o644)
      }
    }
  }
  for (const [remote, refs] of repo.remoteRefs) {
    const path = join(root, "..", `${remote}.git`)
    mkdirSync(path)
    git(path, [
      "init",
      "--bare",
      "--quiet",
      "--initial-branch=main",
      "--object-format=sha1",
    ])
    git(path, ["config", "core.logAllRefUpdates", "true"])
    cpSync(join(repoPath, ".git", "objects"), join(path, "objects"), {
      recursive: true,
    })
    for (const oid of repo.unfetchedCommits)
      writeObject(path, repo.objects.get(oid)!)
    for (const [ref, sha] of refs) git(path, ["update-ref", ref, sha])
  }
  return { repoPath, realPath, git }
}
