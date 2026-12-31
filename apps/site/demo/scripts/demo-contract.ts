import assert from "node:assert/strict"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createDemoBackend, imageUrl } from "../backend"
import { gitObject } from "../objects"
import { fixedSeedAnchor, seedRepository } from "../seed"
import type { SyncStatus } from "@workspace/ipc/generated/SyncStatus"
import type { OperationResult } from "@workspace/ipc/generated/OperationResult"
import type { FileDiff } from "@workspace/ipc/generated/FileDiff"
import type { Command, CommandArgs } from "@workspace/ipc/commands"
import { inheritedGitEnvironment, materialize } from "./demo-repository"

if (process.platform === "win32") {
  throw new Error(
    "The demo contract requires macOS or Linux to isolate the server profile.",
  )
}
const gitVersion = Bun.spawnSync(["git", "--version"], { stderr: "ignore" })
const version = gitVersion.stdout.toString().trim()
const [, major, minor] = /^git version (\d+)\.(\d+)/.exec(version) ?? []
if (!(Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 45))) {
  throw new Error(
    `The demo contract requires Git 2.45 or newer. Found ${version || "no Git installation"}.`,
  )
}

const root = realpathSync(mkdtempSync(join(tmpdir(), "git-nav-contract-")))
const home = join(root, "profile")
const shim = join(root, "bin")
const clockFile = join(root, "clock")
const pullsDirectory = join(root, "pulls")
const checkoutRoot = join(root, "demo")
const gitEnv = {
  LC_ALL: "C",
  GIT_ADVICE: "1",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
}
let stopServer: (() => Promise<unknown>) | undefined

async function startServer(remoteUrl: string) {
  const cwd = join(import.meta.dir, "../../../desktop")
  const env = inheritedGitEnvironment()
  const assets = Bun.spawnSync(["bun", "run", "--bun", "vite", "build"], {
    cwd,
    env,
    stdout: "inherit",
    stderr: "inherit",
  })
  assert(
    assets.success,
    "Could not build the frontend assets for the demo contract.",
  )
  const cargoTarget = Bun.spawnSync(["rustc", "-vV"])
    .stdout.toString()
    .match(/^host: (.+)$/m)?.[1]
  assert(cargoTarget, "Could not determine the Cargo host target.")
  // Isolate app storage when running the server while sharing Cargo's build cache.
  const runner = [
    "env",
    `HOME=${home}`,
    `XDG_DATA_HOME=${home}`,
    `XDG_CACHE_HOME=${home}`,
    `PATH=${shim}:${process.env.PATH ?? ""}`,
    `GIT_NAV_CONTRACT_CLOCK=${clockFile}`,
    `GIT_NAV_CONTRACT_GIT=${Bun.which("git")}`,
    `GIT_NAV_CONTRACT_ORIGIN=${join(root, "origin.git")}`,
    `GIT_NAV_CONTRACT_ORIGIN_URL=${remoteUrl}`,
    `GIT_NAV_CONTRACT_PULLS=${pullsDirectory}`,
    ...Object.entries(gitEnv).map(([key, value]) => `${key}=${value}`),
  ]
  const server = Bun.spawn(
    [
      "cargo",
      "run",
      "--manifest-path",
      "src-tauri/Cargo.toml",
      "--target",
      cargoTarget,
      "--config",
      `target.${cargoTarget}.runner=${JSON.stringify(runner)}`,
      "--",
      "serve",
      "--foreground",
      "--no-token",
      "--host",
      "127.0.0.1",
      "--port",
      "0",
    ],
    { cwd, env, stdout: "pipe", stderr: "inherit" },
  )
  stopServer = async () => {
    server.kill()
    await server.exited
  }
  const reader = server.stdout.getReader()
  const decoder = new TextDecoder()
  let output = ""
  while (true) {
    const { done, value } = await reader.read()
    if (done)
      throw new Error(
        `Git Nav exited before listening (${await server.exited}).`,
      )
    output += decoder.decode(value, { stream: true })
    const url = output.match(
      /Git Nav is serving at (http:\/\/127\.0\.0\.1:\d+)/,
    )?.[1]
    if (url) return url
  }
}

function mapPaths(value: unknown, from: string, to: string): unknown {
  if (typeof value === "string") {
    return value.replaceAll(
      new RegExp(`(^|[\\s:'"(])${RegExp.escape(from)}(?=$|[/\\s:'")])`, "g"),
      (_, boundary: string) => boundary + to,
    )
  }
  if (Array.isArray(value)) return value.map((item) => mapPaths(item, from, to))
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        mapPaths(item, from, to),
      ]),
    )
  }
  return value
}

type Args = Record<string, unknown>
type CaseArgs<C extends Command> =
  CommandArgs<C> extends { repoPath: string } ?
    Omit<CommandArgs<C>, "repoPath"> & { repoPath?: string }
  : CommandArgs<C>
type Case = {
  [C in Command]: Record<never, never> extends CaseArgs<C> ?
    [command: C, args?: CaseArgs<C>]
  : [command: C, args: CaseArgs<C>]
}[Command]

try {
  mkdirSync(home)
  mkdirSync(shim)
  // Both backends use the same action clock so new object IDs can be compared exactly.
  writeFileSync(
    join(shim, "git"),
    `#!/bin/sh
date=$(cat "$GIT_NAV_CONTRACT_CLOCK")
export GIT_COMMITTER_DATE="$date"
case " $* " in
  *" --amend "*|*" cherry-pick "*|*" rebase "*) ;;
  *) export GIT_AUTHOR_DATE="$date" ;;
esac
case " $* " in
  *" fetch "*|*" push "*) exec "$GIT_NAV_CONTRACT_GIT" -c "url.$GIT_NAV_CONTRACT_ORIGIN.insteadOf=$GIT_NAV_CONTRACT_ORIGIN_URL" "$@" ;;
esac
exec "$GIT_NAV_CONTRACT_GIT" "$@"
`,
    { mode: 0o700 },
  )
  writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, "")
  const repo = seedRepository(fixedSeedAnchor)
  mkdirSync(pullsDirectory)
  const pulls = repo.pullRequests.map((pr) => ({
    number: pr.number,
    title: pr.title,
    state: pr.state === "merged" || pr.state === "closed" ? "closed" : "open",
    draft: pr.state === "draft",
    merged_at: pr.state === "merged" ? "2025-03-06T12:00:00Z" : null,
    merge_commit_sha: pr.mergeCommitSha,
    updated_at: "2025-03-07T12:00:00Z",
    head: {
      ref: pr.branch,
      sha: pr.headSha,
      repo: { full_name: pr.repository },
    },
    base: { repo: { full_name: pr.repository } },
  }))
  for (const state of ["open", "closed", "all"]) {
    writeFileSync(
      join(pullsDirectory, state),
      JSON.stringify(
        pulls.filter((pr) => state === "all" || pr.state === state),
      ),
    )
  }
  writeFileSync(
    join(shim, "gh"),
    `#!/bin/sh
case "$*" in
  *"state=closed"*) state=closed ;;
  *"state=open"*) state=open ;;
  *"state=all"*) state=all ;;
  *) exit 1 ;;
esac
printf 'HTTP/1.1 200 OK\\r\\nContent-Type: application/json\\r\\n\\r\\n'
exec cat "$GIT_NAV_CONTRACT_PULLS/$state"
`,
    { mode: 0o700 },
  )

  const repoPath = repo.path
  writeFileSync(clockFile, `@${repo.clock + 1} ${repo.identity.timezone}`)
  const project = `${repoPath}/.git`
  const springTip = repo.refs.get("refs/heads/release/spring")!
  const local = createDemoBackend(repo)
  const { realPath } = materialize(repo, checkoutRoot, gitEnv)
  const server = await startServer(repo.remotes.get("origin")!)

  async function http<T>(command: string, args: Args) {
    const mapped = mapPaths(args, "/demo", checkoutRoot) as Args
    if (command === "stream_commit_graph") {
      const query = new URLSearchParams(
        Object.entries(mapped).map(([key, value]) => [key, String(value)]),
      )
      const response = await fetch(`${server}/api/${command}?${query}`)
      const raw = await response.text()
      if (!response.ok) throw new Error(raw)
      const batches: unknown[] = []
      let done = null
      for (const match of raw.matchAll(/^event: (\w+)\ndata: (.+)$/gm)) {
        const [, event, data] = match
        const payload = JSON.parse(data)
        if (event === "failed") throw new Error(payload)
        if (event === "batch") batches.push(payload)
        if (event === "done") done = payload
      }
      assert(done, "Graph stream did not finish.")
      return { batches, done } as T
    }
    const response = await fetch(`${server}/api/${command}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(mapped),
    })
    if (!response.ok) throw new Error(await response.text())
    return response.json() as Promise<T>
  }

  async function renderedDiff(
    diff: FileDiff,
    urlFor: (token: string) => string,
  ) {
    async function renderSide(side: FileDiff["oldBinary"]) {
      if (!side?.imageToken) return side
      const response = await fetch(urlFor(side.imageToken))
      assert(response.ok, "Could not fetch diff_image.")
      // Compare the image payload because transport tokens are opaque and independently minted.
      return {
        ...side,
        imageToken: {
          type: response.headers.get("content-type"),
          bytes: await response.bytes(),
        },
      }
    }
    return {
      ...diff,
      oldBinary: await renderSide(diff.oldBinary),
      newBinary: await renderSide(diff.newBinary),
    }
  }

  let compared = 0
  async function compare([command, args]: Case) {
    const input = { repoPath, ...args }
    try {
      writeFileSync(clockFile, `@${repo.clock + 1} ${repo.identity.timezone}`)
      let fake: unknown = await local(command, input)
      let real = mapPaths(await http(command, input), checkoutRoot, "/demo")
      if (command === "push_ref") {
        real = mapPaths(
          real,
          join(root, "origin.git"),
          repo.remotes.get("origin")!,
        )
      }
      if (command === "diff_file") {
        fake = await renderedDiff(fake as FileDiff, imageUrl)
        real = await renderedDiff(
          real as FileDiff,
          (token) => `${server}/api/diff_image/${encodeURIComponent(token)}`,
        )
      }
      assert.deepStrictEqual(fake, real)
      compared++
      return fake
    } catch (cause) {
      throw new Error(`${command} ${JSON.stringify(input)}`, { cause })
    }
  }

  const someDiff = {
    baseRef: "origin/main",
    headRef: "feature/photos",
    mergeBase: true,
  }
  await local("open_repository", { path: repoPath })
  await http("open_repository", { path: repoPath })
  const reads: Case[] = [
    ["stream_commit_graph"],
    ["stream_commit_graph", { offset: 2, limit: 5 }],
    [
      "stream_commit_graph",
      { repoPath: "/demo/fieldnotes-photos", offset: 80 },
    ],
    ["reference_picker_commits"],
    ["commit_details", { hash: "HEAD" }],
    ["tag_details", { tag: "v0.8.0" }],
    ["tag_details", { tag: "v0.4.0" }],
    ["stash_list"],
    ["repository_references"],
    ...["HEAD", "HEAD~2^2", "v0.8.0", "stash@{0}^1", ":worktree"].map(
      (revision): Case => ["resolve_revision", { revision }],
    ),
    ["select_branch_range", { reference: "refs/heads/feature/photos" }],
    [
      "ref_divergence",
      { reference: "feature/photos", against: "origin/feature/photos" },
    ],
    ["branch_sync"],
    ["repository_fingerprint"],
    ["repository_fingerprint", { repoPath: "/demo/fieldnotes-photos" }],
    ["repository_state"],
    ["repository_state", { repoPath: "/demo/fieldnotes-spring" }],
    ["branch_operation_state", { branch: "feature/photos" }],
    ["branch_operation_state", { branch: "nonexistent" }],
    ["worktree_status"],
    ["worktree_status", { worktreePaths: ["/demo/fieldnotes-photos"] }],
    ["working_tree"],
    ["working_tree", { repoPath: "/demo/fieldnotes-photos" }],
    ["working_tree", { repoPath: "/demo/fieldnotes-spring" }],
    ["compare_refs", { ...someDiff, ignoreWhitespace: false }],
    [
      "compare_refs",
      { ...someDiff, headRef: "missing", ignoreWhitespace: false },
    ],
    [
      "compare_refs",
      {
        baseRef: "HEAD",
        headRef: ":worktree",
        mergeBase: false,
        ignoreWhitespace: false,
      },
    ],
    [
      "compare_refs",
      {
        baseRef: ":empty-tree",
        headRef: "HEAD",
        mergeBase: false,
        ignoreWhitespace: true,
      },
    ],
    ["merge_base", { left: "main", right: "feature/us-units" }],
    ["predict_merge_conflicts", { source: "feature/us-units", into: "main" }],
    ["predict_merge_conflicts", { source: "feature/photos", into: "main" }],
    ["diff_stat", { base: ":empty-tree", head: "HEAD" }],
    ["diff_stat", { base: "main~1", head: "main" }],
    [
      "diff_file",
      {
        baseSha: "HEAD",
        headSha: ":index",
        oldPath: "docs/guide.md",
        newPath: "docs/trail-guide.md",
        isBinary: false,
      },
    ],
    [
      "diff_file",
      {
        baseSha: ":index",
        headSha: ":worktree",
        newPath: "notes.md",
        isBinary: false,
      },
    ],
    [
      "diff_file",
      {
        baseSha: ":index",
        headSha: ":worktree",
        oldPath: "assets/badge.png",
        newPath: "assets/badge.png",
        isBinary: true,
      },
    ],
    ["viewed_files", someDiff],
    ["sidebar_projects"],
    ["project_by_id", { project }],
    ["project_snapshot", { path: "/demo/fieldnotes-photos" }],
    ["project_icon"],
    ["list_directory", { path: repoPath }],
    ["project_layout", { project, clientId: "contract" }],
    ["settings"],
  ]
  for (const read of reads) await compare(read)

  const compareActions: { action: Case; after: Case[] }[] = [
    {
      action: ["set_setting", { key: "theme", value: "dark" }],
      after: [["settings"]],
    },
    {
      action: [
        "save_project_layout",
        { project, clientId: "contract", layout: { path: repoPath } },
      ],
      after: [["project_layout", { project, clientId: "contract" }]],
    },
    {
      action: [
        "set_file_viewed",
        { ...someDiff, path: "src/photos.ts", identity: "photo", viewed: true },
      ],
      after: [["viewed_files", someDiff]],
    },
    {
      action: ["remove_sidebar_project", { project }],
      after: [["sidebar_projects"]],
    },
    {
      action: ["open_repository", { path: "/demo/fieldnotes-photos" }],
      after: [["sidebar_projects"]],
    },
  ]
  for (const { action, after } of compareActions) {
    await compare(action)
    for (const read of after) await compare(read)
  }

  // Filesystem timestamps in the Rust fingerprint have no in-memory equivalent.
  const fingerprint = "working_tree_fingerprint"
  const beforeReal = await http<string>(fingerprint, { repoPath })
  const beforeFake = await local(fingerprint, { repoPath })
  const changed = "Try the ridgeline loop after rain.\n"
  writeFileSync(join(realPath(repoPath), "notes.md"), changed)
  repo.worktrees.get(repoPath)!.files.set("notes.md", {
    mode: "100644",
    oid: repo.store(gitObject("blob", changed)),
  })
  assert.notEqual(
    await http(fingerprint, { repoPath }),
    beforeReal,
    "Real worktree fingerprint did not change.",
  )
  assert.notEqual(
    await local(fingerprint, { repoPath }),
    beforeFake,
    "Demo worktree fingerprint did not change.",
  )
  await compare(["working_tree"])
  for (const action of [
    ["stage_files", { paths: ["assets/badge.png", "notes.md"] }],
    ["unstage_files", { paths: ["notes.md"] }],
    ["stage_files", { paths: ["notes.md"] }],
  ] satisfies Case[]) {
    await compare(action)
    await compare(["working_tree"])
  }
  for (const amend of [false, true]) {
    const { branch, headSha, indexFingerprint } = await local("working_tree", {
      repoPath,
    })
    await compare([
      "commit_changes",
      {
        branch,
        headSha,
        indexFingerprint,
        amend,
        message: amend ? "Document river loop" : "Record river loop",
      },
    ])
    for (const read of [
      ["working_tree"],
      ["repository_references"],
      ["commit_details", { hash: "HEAD" }],
      ["stream_commit_graph"],
    ] satisfies Case[])
      await compare(read)
  }
  const checkout = { create: null, track: false, detach: false, stash: false }
  const park = "/demo/fieldnotes-spring"
  await compare([
    "create_branch",
    {
      name: "feature",
      startPoint: "HEAD",
      options: { checkout: false, track: false },
    },
  ])
  await compare(["rename_branch", { branch: "main", name: "feature" }])
  for (const action of [
    [
      "create_branch",
      {
        name: "demo/trails",
        startPoint: "HEAD",
        options: { checkout: true, track: false },
      },
    ],
    ["rename_branch", { branch: "demo/trails", name: "demo/loop" }],
    ["set_repository_default_branch", { reference: "refs/heads/demo/loop" }],
    [
      "checkout_ref",
      {
        repoPath: park,
        reference: "v0.8.0",
        options: { ...checkout, detach: true },
      },
    ],
    [
      "checkout_ref",
      { repoPath: park, reference: "release/spring", options: checkout },
    ],
    ["checkout_ref", { reference: "main", options: checkout }],
    ["delete_branch", { branch: "demo/loop", remoteTracking: false }],
    [
      "set_repository_default_branch",
      { reference: "refs/remotes/origin/main" },
    ],
    [
      "create_tag",
      {
        name: "demo/v1",
        target: "HEAD",
        message: "Field test\n\nChecked the river loop.",
      },
    ],
    ["delete_tag", { name: "demo/v1" }],
  ] satisfies Case[]) {
    await compare(action)
    for (const read of [
      ["repository_references"],
      ["repository_state"],
      ["worktree_status"],
      ["working_tree"],
      ["working_tree", { repoPath: park }],
      ["tag_details", { tag: "demo/v1" }],
    ] satisfies Case[])
      await compare(read)
  }
  await compare([
    "watch_repository",
    { clientId: "contract", isVisible: false },
  ])
  await compare(["unwatch_repository", { clientId: "contract" }])
  const worktree = repo.worktrees.get(repoPath)!
  for (const [file, content] of [
    ["field-log.md", "Reach the river before noon.\n"],
    ["packing.md", "Pack a rain jacket.\n"],
  ]) {
    writeFileSync(join(realPath(repoPath), file), content)
    worktree.files.set(file, {
      mode: "100644",
      oid: repo.store(gitObject("blob", content)),
    })
  }
  await compare(["stage_files", { paths: ["field-log.md"] }])
  await compare(["working_tree"])
  for (const action of ["apply", "pop"]) {
    await compare([
      "stash_changes",
      { message: `Contract stash ${action}`, includeUntracked: true },
    ])
    await compare(["stash_list"])
    await compare(["working_tree"])
    await compare(["repository_fingerprint"])
    const [{ sha, name }] = await local("stash_list", {
      repoPath,
    })
    await compare(["stash_action", { name, sha, action }])
    await compare(["working_tree"])
    await compare(["stash_list"])
  }
  const [{ sha, name }] = await local("stash_list", { repoPath })
  await compare(["stash_action", { name, sha, action: "drop" }])
  await compare(["stash_list"])
  const historyReads: Case[] = [
    ["repository_references"],
    ["worktree_status"],
    ["working_tree"],
    ["stream_commit_graph"],
  ]
  async function compareStep(action: Case, reads = historyReads) {
    const result = await compare(action)
    for (const read of reads) await compare(read)
    return result
  }
  await compare([
    "stash_changes",
    { message: "Clean main for merge", includeUntracked: true },
  ])
  const mainMerge = (await compareStep([
    "merge_ref",
    {
      source: "feature/photos",
      into: "main",
      options: { mode: "noFastForward", message: null },
    },
  ])) as OperationResult
  assert.equal(mainMerge.outcome, "completed")
  await compareStep(["undo_ref_updates", { updates: mainMerge.updates }])
  const [savedMain] = await local("stash_list", { repoPath })
  await compare([
    "stash_action",
    { sha: savedMain.sha, name: savedMain.name, action: "pop" },
  ])
  await compare(["working_tree"])

  for (const source of ["v0.8.0", "refs/tags/v0.8.0"]) {
    const taggedMerge = (await compareStep(
      [
        "merge_ref",
        {
          source,
          into: "release/spring",
          options: { mode: "noFastForward", message: null },
        },
      ],
      [...historyReads, ["working_tree", { repoPath: park }]],
    )) as OperationResult
    assert.equal(taggedMerge.outcome, "completed")
    await compareStep(["undo_ref_updates", { updates: taggedMerge.updates }])
  }

  for (const [mode, into] of [
    ["noFastForward", "contract/merge"],
    ["squash", "contract/squash"],
    ["fastForwardOnly", "contract/fast-forward"],
  ]) {
    await compareStep([
      "create_branch",
      {
        name: into,
        startPoint: "origin/main",
        options: { checkout: false, track: false },
      },
    ])
    const result = (await compareStep([
      "merge_ref",
      {
        source: mode === "fastForwardOnly" ? "main" : "feature/photos",
        into,
        options: {
          mode,
          message: mode === "squash" ? "Squash photo attribution" : null,
        },
      },
    ])) as OperationResult
    assert.equal(result.outcome, "completed")
    await compareStep(["undo_ref_updates", { updates: result.updates }])
  }
  await compareStep([
    "merge_ref",
    {
      source: "feature/us-units",
      into: "contract/merge",
      options: { mode: "default", message: null },
    },
  ])
  for (const mode of ["soft", "mixed", "hard"]) {
    await compareStep(
      [
        "reset_branch",
        {
          target: "refs/remotes/origin/main",
          mode,
          branch: "release/spring",
          moveOnly: false,
        },
      ],
      [
        ...historyReads.filter(([command]) => command !== "working_tree"),
        ["working_tree", { repoPath: park }],
      ],
    )
  }
  const replay = {
    base: "origin/main",
    tip: "feature/photos",
    into: "contract/replay",
  }
  await compareStep([
    "create_branch",
    {
      name: replay.into,
      startPoint: "main",
      options: { checkout: false, track: false },
    },
  ])
  await compareStep([
    "predict_cherry_pick_conflicts",
    { ...replay, onto: replay.into },
  ])
  await compareStep(["cherry_pick_range", replay])
  await compareStep([
    "predict_cherry_pick_conflicts",
    { ...replay, onto: replay.into },
  ])
  await compareStep([
    "predict_revert_conflicts",
    { ...replay, onto: replay.into },
  ])
  await compareStep(["revert_range", replay])
  const rebase = {
    branch: "feature/photos",
    onto: "main",
    upstream: "origin/main",
  }
  await compareStep([
    "create_branch",
    {
      name: "contract/rebase",
      startPoint: rebase.branch,
      options: { checkout: false, track: false },
    },
  ])
  await compareStep(["predict_rebase_conflicts", rebase])
  await compareStep(["rebase_onto", { ...rebase, branch: "contract/rebase" }])
  const rebasedConflict = {
    branch: "feature/us-units",
    onto: "main",
    upstream: "release/spring~3",
  }
  await compareStep(["predict_rebase_conflicts", rebasedConflict])
  await compareStep([
    "rebase_onto",
    { ...rebasedConflict, upstream: "release/spring" },
  ])
  const options = {
    deleteMergedPullRequestBranches: false,
    deleteMergedBranches: true,
    deleteSquashMergedBranches: true,
    includeRemoteBranches: false,
  }
  await compareStep([
    "reset_branch",
    {
      target: springTip,
      mode: "hard",
      branch: "release/spring",
      moveOnly: false,
    },
  ])
  await compare(["inferred_squash_merge_edges"])
  await compare(["preview_cleanup_candidates", { options }])
  await compare(["preview_fast_forward_candidates", { options }])
  await compareStep([
    "fast_forward_merged_branches",
    {
      options,
      target: "refs/remotes/origin/main",
      branches: ["release/spring"],
    },
  ])
  await compareStep([
    "delete_squashed_branches",
    { options, references: ["refs/heads/feature/gpx"] },
  ])
  await compare(["inferred_squash_merge_edges"])
  const teammateBranch = "team/gpx-notes"
  const teammateRef = `refs/heads/${teammateBranch}`
  const pushOptions = {
    remote: "origin",
    force: false,
    setUpstream: true,
    delete: false,
  }
  async function rejectedPush(
    reference: string,
    reason: string,
    args = {},
    overrides = {},
  ) {
    const result = (await compare([
      "push_ref",
      {
        reference,
        options: { ...pushOptions, setUpstream: false, ...overrides },
        ...args,
      },
    ])) as OperationResult
    assert.equal(result.outcome, "failed")
    assert(result.message.includes(reason), result.message)
  }
  await compareStep([
    "create_branch",
    {
      name: teammateBranch,
      startPoint: "origin/feature/gpx",
      options: { checkout: false, track: false },
    },
  ])
  await rejectedPush(teammateRef, "(fetch first)")
  await rejectedPush(teammateRef, "(stale info)", {}, { force: true })
  const refresh = {
    repoPath,
    reason: "manual",
  } satisfies CommandArgs<"refresh_repository">
  const clientId = "contract-sync"
  await http("watch_repository", { repoPath, clientId, isVisible: false })
  const refreshDemo = () => local("refresh_repository", refresh)
  const refreshServer = () => http<SyncStatus>("refresh_repository", refresh)
  const fakeSync = await refreshDemo()
  const realSync = mapPaths(
    await refreshServer(),
    checkoutRoot,
    "/demo",
  ) as SyncStatus
  // Fetch completion and success times come from the respective wall clocks.
  const syncShape = (status: SyncStatus) => {
    const shape = (track: SyncStatus["fetch"]) => ({
      ...track,
      completedAt: track.completedAt === null ? null : "recorded",
      succeededAt: track.succeededAt === null ? null : "recorded",
    })
    return {
      ...status,
      fetch: shape(status.fetch),
      pullRequests: shape(status.pullRequests),
      pullRequestsVersion: status.pullRequestsVersion !== null,
    }
  }
  assert.deepEqual(syncShape(fakeSync), syncShape(realSync))
  assert.ok(realSync.pullRequestsVersion)
  assert.equal(
    (await refreshDemo()).pullRequestsVersion,
    fakeSync.pullRequestsVersion,
  )
  assert.equal(
    (await refreshServer()).pullRequestsVersion,
    realSync.pullRequestsVersion,
  )
  await http("unwatch_repository", { clientId })
  compared++
  await compare(["branch_pull_requests"])
  await compare(["squashed_branch_candidates"])
  await compare([
    "preview_cleanup_candidates",
    { options: { ...options, deleteMergedPullRequestBranches: true } },
  ])
  const remoteReads: Case[] = [
    ...historyReads,
    ["branch_sync"],
    ["repository_fingerprint"],
  ]
  for (const read of remoteReads) await compare(read)
  await rejectedPush(teammateRef, "(non-fast-forward)")
  await rejectedPush(
    teammateRef,
    "(remote ref updated since checkout)",
    {},
    { force: true },
  )
  const linkedPath = "/demo/fieldnotes-spring"
  for (const reference of [teammateBranch, "release/spring"]) {
    await compareStep([
      "checkout_ref",
      {
        repoPath: linkedPath,
        reference,
        options: { create: null, track: false, detach: false, stash: false },
      },
    ])
    if (reference === teammateBranch) {
      await rejectedPush(teammateRef, "tip of your current branch", {
        repoPath: linkedPath,
      })
    }
  }
  await rejectedPush("refs/heads/contract/missing", "does not match any")
  await rejectedPush(
    "contract/missing",
    "remote ref does not exist",
    {},
    { delete: true },
  )
  await rejectedPush(
    teammateRef,
    "Could not read from remote repository",
    {},
    { remote: "missing-origin" },
  )
  const tagName = "contract/push-tag"
  const tag = `refs/tags/${tagName}`
  await compareStep([
    "create_tag",
    { name: tagName, target: "HEAD", message: null },
  ])
  await compare([
    "push_ref",
    { reference: tag, options: { ...pushOptions, setUpstream: false } },
  ])
  await compareStep(["delete_tag", { name: tagName }])
  await compareStep([
    "create_tag",
    { name: tagName, target: "HEAD~1", message: null },
  ])
  await rejectedPush(tag, "(already exists)")
  await rejectedPush(tag, "(stale info)", {}, { force: true })
  const pullBranch = "contract/pull"
  await compareStep([
    "create_branch",
    {
      name: pullBranch,
      startPoint: "origin/team/gpx-notes",
      options: { checkout: false, track: true },
    },
  ])
  await compareStep([
    "reset_branch",
    {
      target: "origin/feature/gpx",
      mode: "hard",
      branch: pullBranch,
      moveOnly: true,
    },
  ])
  await compareStep(["pull_branch", { branch: pullBranch }], remoteReads)
  await compareStep(
    [
      "push_ref",
      { reference: "refs/heads/contract/rebase", options: pushOptions },
    ],
    remoteReads,
  )
  await compareStep(
    [
      "push_ref",
      {
        reference: "contract/rebase",
        options: { ...pushOptions, setUpstream: false, delete: true },
      },
    ],
    remoteReads,
  )
  const deleteCurrent = (await compare([
    "push_ref",
    {
      reference: "main",
      options: { ...pushOptions, setUpstream: false, delete: true },
    },
  ])) as OperationResult
  assert.equal(deleteCurrent.outcome, "failed")
  assert.match(deleteCurrent.message, /refusing to delete the current branch/)
  console.log(
    `Passed ${compared} response comparisons and both working-tree fingerprint checks.`,
  )
} finally {
  await stopServer?.()
  rmSync(root, { recursive: true, force: true })
}
