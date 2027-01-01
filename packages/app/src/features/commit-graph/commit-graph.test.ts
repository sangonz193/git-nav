import type { BranchPullRequest } from "@workspace/ipc/generated/BranchPullRequest"
import type { BranchSync } from "@workspace/ipc/generated/BranchSync"
import type { StashEntry } from "@workspace/ipc/generated/StashEntry"
import { describe, expect, test } from "bun:test"

import {
  ancestryPath,
  branchesContaining,
  chipAriaLabel,
  chipDescription,
  chipKey,
  chipLabel,
  chipStatus,
  chipWidth,
  commitSelection,
  defaultBranchHistory,
  detachedWorktrees,
  displayRefs,
  fitGraphWidth,
  GRAPH_HEADER_HEIGHT,
  GRAPH_MAX_WIDTH,
  GRAPH_MIN_WIDTH,
  GRAPH_CHUNK_ROWS,
  graphChunk,
  graphChunks,
  githubAvatarUrl,
  indexPullRequests,
  initials,
  isCurrentCheckout,
  laneColor,
  LANE_WIDTH,
  chipsContainSelectedRef,
  parentEdgeColor,
  persistedGraphPanelParams,
  persistedSelectionHashes,
  persistedSelectionRange,
  persistedSelectionRestore,
  pullRequestDescription,
  pullRequestLabel,
  refSelection,
  relativeDate,
  remoteState,
  remoteBranchName,
  rowChips,
  splitRefLabel,
  stackParent,
  startsLane,
  syncCounts,
  syncDescription,
  unpushedHashes,
  unpushedLanes,
  visibleChipCount,
  worktreeChanges,
  worktreeTooltipFacts,
  type Commit,
  type RowWorktree,
  worktreeBranchState,
} from "./commit-graph"

function worktree(overrides: Partial<RowWorktree>) {
  return {
    branch: null,
    changedFiles: 0,
    head: "a",
    isCurrent: false,
    name: "wt",
    path: "/wt",
    pendingOperation: null,
    untrackedFiles: 0,
    ...overrides,
  }
}

function commit(hash: string, parents: string[] = [], refs: string[] = []) {
  return {
    hash,
    parents,
    author: "Ada",
    date: "2026-01-01T00:00:00Z",
    refs,
    subject: hash,
    lane: 0,
    parentLanes: [],
    laneCount: 1,
    incomingLanes: [],
    activeLanes: [],
    authorGithubId: null,
  }
}

const linear = [
  commit("a", ["b"]),
  commit("b", ["c"]),
  commit("c", ["d"]),
  commit("d"),
]

const sideBranch = [
  commit("a", ["b"]),
  commit("x", ["c"]),
  commit("b", ["c"]),
  commit("c"),
]

const merged = [
  commit("m", ["f", "g"]),
  commit("f", ["b"]),
  commit("g", ["b"]),
  commit("b", ["c"]),
  commit("c"),
]

describe("ancestryPath", () => {
  test("selects every commit between the endpoints of a linear chain", () => {
    expect(ancestryPath(linear, 0, 2).map((c) => c.hash)).toEqual([
      "a",
      "b",
      "c",
    ])
  })

  test("skips a sibling branch commit that sits between the endpoints", () => {
    expect(ancestryPath(sideBranch, 0, 3).map((c) => c.hash)).toEqual([
      "a",
      "b",
      "c",
    ])
  })

  test("skips a commit reachable from the tip that is not an ancestor of the base", () => {
    expect(ancestryPath(merged, 0, 2).map((c) => c.hash)).toEqual(["m", "g"])
  })

  test("selects nothing for two unrelated sibling tips", () => {
    expect(ancestryPath(sideBranch, 0, 1)).toEqual([])
  })

  test("gives the same result regardless of endpoint order", () => {
    expect(ancestryPath(sideBranch, 3, 0)).toEqual(
      ancestryPath(sideBranch, 0, 3),
    )
  })

  test("selects only the commit itself for a single index", () => {
    expect(ancestryPath(sideBranch, 1, 1).map((c) => c.hash)).toEqual(["x"])
  })

  test("selects both parent lines of a merge in range", () => {
    expect(ancestryPath(merged, 0, 3).map((c) => c.hash)).toEqual([
      "m",
      "f",
      "g",
      "b",
    ])
  })

  test("selects down to a root commit endpoint", () => {
    expect(ancestryPath(linear, 0, 3).map((c) => c.hash)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ])
  })
})

describe("commitSelection", () => {
  test("reports the newest selected commit as the tip", () => {
    expect(commitSelection(linear, 2, 0)?.tip.hash).toBe("a")
  })

  test("resolves the base to the first parent of the oldest selected commit", () => {
    expect(commitSelection(linear, 0, 2)?.base?.hash).toBe("d")
  })

  test("resolves the base to the first parent of an oldest merge commit", () => {
    expect(commitSelection(merged, 0, 0)?.base?.hash).toBe("f")
  })

  test("leaves the base null for a root commit", () => {
    expect(commitSelection(linear, 0, 3)?.base).toBeNull()
  })

  test("leaves the base null when the parent has not streamed in yet", () => {
    expect(commitSelection(linear.slice(0, 3), 0, 2)?.base).toBeNull()
  })

  test("returns null when the endpoints share no ancestry path", () => {
    expect(commitSelection(sideBranch, 0, 1)).toBeNull()
  })
})

describe("displayRefs", () => {
  const worktrees = [
    worktree({ branch: "main", name: "main", path: "/repos/main" }),
  ]

  test("orders the current checkout, other worktrees, locals, remotes and tags", () => {
    const refs = displayRefs(
      [
        "refs/remotes/origin/staging",
        "refs/heads/main",
        "refs/remotes/origin/main",
        "tag: refs/tags/v1.0.0",
        "HEAD -> refs/heads/feature",
        "refs/remotes/origin/feature",
      ],
      { worktrees },
    )
    expect(refs.map((ref) => [ref.label, ref.remote])).toEqual([
      ["feature", "origin"],
      ["main", "origin"],
      ["origin/staging", "origin"],
      ["v1.0.0", null],
    ])
    expect(refs[0].checkedOut).toBe(true)
    expect(refs[1].worktrees).toEqual(worktrees)
  })

  test("pairs a local branch with its remote into one entry", () => {
    expect(
      displayRefs(["refs/heads/main", "refs/remotes/origin/main"]),
    ).toEqual([
      {
        branch: "main",
        label: "main",
        checkedOut: false,
        kind: "branch",
        pullRequests: [],
        remote: "origin",
        sync: null,
        tracksDefault: false,
        tracksRemote: false,
        worktrees: [],
      },
    ])
  })

  test("keeps an unpushed local branch and a remote-only branch separate", () => {
    expect(
      displayRefs(["refs/heads/main", "refs/remotes/origin/staging"]).map(
        (ref) => ref.label,
      ),
    ).toEqual(["main", "origin/staging"])
    expect(
      displayRefs(["refs/heads/main", "refs/remotes/origin/staging"]).map(
        (ref) => ref.branch,
      ),
    ).toEqual(["main", null])
  })

  test("excludes origin/HEAD", () => {
    expect(
      displayRefs([
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/staging",
      ]).map((ref) => ref.label),
    ).toEqual(["origin/staging"])
  })

  test("includes the checked out branch even when it has no ref of its own", () => {
    expect(displayRefs(["HEAD -> refs/heads/feature"])).toEqual([
      {
        branch: "feature",
        label: "feature",
        checkedOut: true,
        kind: "branch",
        pullRequests: [],
        remote: null,
        sync: null,
        tracksDefault: false,
        tracksRemote: false,
        worktrees: [],
      },
    ])
  })

  test("marks a detached checkout of a remote branch as checked out", () => {
    expect(displayRefs(["HEAD -> refs/remotes/origin/main"])).toEqual([
      {
        branch: null,
        label: "origin/main",
        checkedOut: true,
        kind: "remote",
        pullRequests: [],
        remote: "origin",
        sync: null,
        tracksDefault: false,
        tracksRemote: false,
        worktrees: [],
      },
    ])
  })

  test("strips the tag prefix and sorts tags last", () => {
    expect(displayRefs(["tag: refs/tags/v1.0.0", "refs/heads/main"])).toEqual([
      {
        branch: "main",
        label: "main",
        checkedOut: false,
        kind: "branch",
        pullRequests: [],
        remote: null,
        sync: null,
        tracksDefault: false,
        tracksRemote: false,
        worktrees: [],
      },
      {
        branch: null,
        label: "v1.0.0",
        checkedOut: false,
        kind: "tag",
        pullRequests: [],
        remote: null,
        sync: null,
        tracksDefault: false,
        tracksRemote: false,
        worktrees: [],
      },
    ])
  })
})

describe("displayRefs with other remotes", () => {
  const remotes = ["origin", "upstream"]

  test("classifies a ref by its namespace and names only a remote the repository has", () => {
    const refs = displayRefs(
      ["refs/remotes/upstream/main", "refs/remotes/pr/110"],
      { remotes },
    )
    expect(refs.map((ref) => [ref.label, ref.kind, ref.remote])).toEqual([
      ["upstream/main", "remote", "upstream"],
      ["pr/110", "remote", null],
    ])
  })

  test("pairs a local branch with whichever remote carries it", () => {
    const [ref] = displayRefs(
      ["refs/heads/main", "refs/remotes/upstream/main"],
      { remotes },
    )
    expect([ref.label, ref.remote]).toEqual(["main", "upstream"])
    expect(ref.branch).toBe("main")
  })

  test("excludes the HEAD of every remote", () => {
    expect(
      displayRefs(
        ["refs/remotes/upstream/HEAD", "refs/remotes/upstream/staging"],
        { remotes },
      ).map((ref) => ref.label),
    ).toEqual(["upstream/staging"])
  })

  test("keeps a local branch named like a remote ref local", () => {
    const [ref] = displayRefs(["refs/heads/upstream/main"], { remotes })
    expect([ref.kind, ref.branch]).toEqual(["branch", "upstream/main"])
  })

  test("reads a pull request only for a ref on the remote they were raised on", () => {
    const pullRequests = indexPullRequests([
      {
        branch: "main",
        remote: "origin",
        host: "github.com",
        repository: "owner/repo",
        movedOnRefs: [],
        number: 1,
        state: "open",
        title: "",
        url: "",
      },
    ])
    expect(
      displayRefs(["refs/remotes/origin/main", "refs/remotes/upstream/main"], {
        pullRequests,
        remotes,
      }).map((ref) => [ref.label, ref.pullRequests.at(0)?.number ?? null]),
    ).toEqual([
      ["origin/main", 1],
      ["upstream/main", null],
    ])
  })
})

describe("pairing a branch with its upstream", () => {
  const remotes = ["origin", "upstream"]
  const tracking = (upstream: string | null) =>
    new Map([
      [
        "main",
        { branch: "main", upstream, ahead: 2, behind: 0, isGone: false },
      ],
    ])

  test("names the remote the branch actually tracks", () => {
    const refs = displayRefs(
      [
        "HEAD -> refs/heads/main",
        "refs/remotes/origin/main",
        "refs/remotes/upstream/main",
      ],
      {
        branchSync: tracking("upstream/main"),
        remotes,
      },
    )
    // The remote that was not paired keeps a chip of its own rather than being consumed.
    expect(refs.map((ref) => [ref.label, ref.remote])).toEqual([
      ["main", "upstream"],
      ["origin/main", "origin"],
    ])
  })

  test("pairs with a differently named upstream", () => {
    const refs = displayRefs(["refs/heads/main", "refs/remotes/origin/trunk"], {
      branchSync: tracking("origin/trunk"),
      remotes,
    })
    expect(refs.map((ref) => [ref.label, ref.remote])).toEqual([
      ["main", "origin"],
    ])
  })

  test("falls back to whichever remote carries the name without tracking data", () => {
    const refs = displayRefs(
      ["refs/heads/main", "refs/remotes/upstream/main"],
      {
        branchSync: tracking(null),
        remotes,
      },
    )
    expect(refs.map((ref) => [ref.label, ref.remote])).toEqual([
      ["main", "upstream"],
    ])
  })

  const pullRequest = (branch: string, number: number) => ({
    branch,
    remote: "origin",
    host: "github.com",
    repository: "owner/repo",
    movedOnRefs: [],
    number,
    state: "open" as const,
    title: "",
    url: "",
  })
  const pullRequests = indexPullRequests([
    pullRequest("main", 1),
    pullRequest("trunk", 2),
  ])

  test("reads the pull request from the upstream while ahead of it", () => {
    const [ref] = displayRefs(["refs/heads/main"], {
      branchSync: tracking("origin/trunk"),
      pullRequests,
      remotes,
    })
    expect(ref.label).toBe("main")
    expect(ref.pullRequests[0]?.number).toBe(2)
  })

  test("does not attach another remote's pull request of the same name", () => {
    const refs = displayRefs(
      ["refs/heads/main", "refs/remotes/upstream/main"],
      {
        branchSync: tracking("upstream/main"),
        pullRequests,
        remotes,
      },
    )
    expect(
      refs.map((ref) => [ref.label, ref.pullRequests.at(0)?.number ?? null]),
    ).toEqual([["main", null]])
  })

  test("leaves a same-named ref on another remote its own chip and pull request", () => {
    const refs = displayRefs(["refs/heads/main", "refs/remotes/origin/main"], {
      branchSync: tracking("upstream/main"),
      pullRequests,
      remotes,
    })
    expect(
      refs.map((ref) => [ref.label, ref.pullRequests.at(0)?.number ?? null]),
    ).toEqual([
      ["main", null],
      ["origin/main", 1],
    ])
  })

  test("takes an untracked branch to be the remote branch of its own name", () => {
    const [ref] = displayRefs(["refs/heads/main"], {
      branchSync: tracking(null),
      pullRequests,
      remotes,
    })
    expect(ref.pullRequests[0]?.number).toBe(1)
  })
})

describe("remoteBranchName", () => {
  test("strips the remote a ref belongs to, not the repository's primary one", () => {
    const [ref] = displayRefs(["refs/remotes/upstream/main"], {
      remotes: ["origin", "upstream"],
    })
    expect(remoteBranchName(ref)).toBe("main")
  })

  test("keeps a slash in the branch name", () => {
    const [ref] = displayRefs(["refs/remotes/origin/feat/graph"], {
      remotes: ["origin"],
    })
    expect(remoteBranchName(ref)).toBe("feat/graph")
  })

  test("reports nothing for a ref that is not on a remote", () => {
    expect(remoteBranchName(displayRefs(["refs/heads/main"])[0])).toBeNull()
    expect(remoteBranchName(displayRefs(["tag: refs/tags/v1"])[0])).toBeNull()
  })
})

describe("rowChips", () => {
  const stash = (name: string): StashEntry => ({
    base: "a",
    branch: "main",
    date: "",
    message: `work on ${name}`,
    name,
    sha: name,
  })

  test("orders locals and stashes ahead of remotes and tags", () => {
    const refs = displayRefs([
      "refs/heads/main",
      "refs/remotes/origin/staging",
      "tag: refs/tags/v1.0.0",
    ])
    const chips = rowChips(refs, [stash("stash@{0}")])
    expect(chips.map((chip) => chip.kind)).toEqual([
      "branch",
      "stash",
      "remote",
      "tag",
    ])
  })

  test("keeps the current checkout first", () => {
    const refs = displayRefs(["refs/heads/other", "HEAD -> refs/heads/main"])
    expect(rowChips(refs, [stash("stash@{0}")]).map(chipKey)).toEqual([
      "refs/heads/main",
      "refs/heads/other",
      "stash:stash@{0}:0",
    ])
  })

  test("keeps distinct stash occurrences keyed across badge reorder and stash reindexing", () => {
    const first = { ...stash("stash@{0}"), sha: "first" }
    const second = { ...stash("stash@{1}"), sha: "second" }
    const duplicate = { ...first, name: "stash@{2}" }
    const tags = ["tag: refs/tags/v1", "tag: refs/tags/v2"]
    const keys = (refs: string[], entries: StashEntry[]) =>
      rowChips(displayRefs(refs), entries).map(chipKey)

    const before = keys(tags, [first, second, duplicate])
    expect(new Set(before).size).toBe(before.length)
    expect(
      keys(
        ["refs/heads/main", ...tags.toReversed()],
        [first, second, duplicate],
      ).slice(1, 4),
    ).toEqual(before.slice(0, 3))
    expect(keys(tags, [{ ...second, name: first.name }])[0]).toBe(before[1])
  })
})

describe("detachedWorktrees", () => {
  test("leaves out a worktree already drawn inside a branch chip", () => {
    const held = worktree({ branch: "main", name: "main", path: "/repos/main" })
    const refs = displayRefs(["refs/heads/main"], { worktrees: [held] })
    expect(refs[0].worktrees).toEqual([held])
    expect(detachedWorktrees(refs, [held])).toEqual([])
  })

  // A rebase and a bisect both leave the worktree on a detached HEAD, so this is the state an interrupted
  // operation is seen in, not a rare one.
  test("keeps a worktree that holds no branch", () => {
    const parked = worktree({ pendingOperation: "rebase", path: "/wt-rebase" })
    const refs = displayRefs(["refs/heads/main"], { worktrees: [parked] })
    expect(refs[0].worktrees).toEqual([])
    expect(detachedWorktrees(refs, [parked])).toEqual([parked])
  })

  test("counts a worktree's uncommitted work in the chip that holds it", () => {
    const dirty = worktree({
      branch: "main",
      changedFiles: 4,
      untrackedFiles: 3,
      name: "main",
    })
    const [chip] = rowChips(
      displayRefs(["refs/heads/main"], { worktrees: [dirty] }),
    )
    const [clean] = rowChips(displayRefs(["refs/heads/main"]))
    expect(worktreeChanges(dirty)).toBe(7)
    expect(chipWidth(chip, 460)).toBeGreaterThan(chipWidth(clean, 460))
  })

  test("orders a detached worktree ahead of the branches it is parked beside", () => {
    const parked = worktree({ name: "wt-rebase", path: "/wt-rebase" })
    const chips = rowChips(
      displayRefs(["refs/heads/main", "tag: refs/tags/v1"]),
      [],
      [parked],
    )
    expect(chips.map((chip) => chip.kind)).toEqual([
      "worktree",
      "branch",
      "tag",
    ])
  })

  test("orders the graph's own detached worktree ahead of branches checked out elsewhere", () => {
    const current = worktree({ isCurrent: true, name: "here", path: "/here" })
    const elsewhere = worktree({ branch: "main", name: "main", path: "/main" })
    const chips = rowChips(
      displayRefs(["refs/heads/main"], { worktrees: [elsewhere] }),
      [],
      [current],
    )
    expect(chips.map((chip) => chip.kind)).toEqual(["worktree", "branch"])
  })

  test("keeps a worktree ahead of the remotes and tags it outranks", () => {
    const parked = worktree({ name: "wt-rebase", path: "/wt-rebase" })
    const chips = rowChips(
      displayRefs([
        "refs/heads/main",
        "refs/remotes/origin/other",
        "tag: refs/tags/v1.0.0",
      ]),
      [],
      [parked],
    )
    const shown = chips.slice(0, visibleChipCount(chips, 200))
    expect(shown.map((chip) => chip.kind)).toEqual(["worktree", "branch"])
  })
})

describe("worktreeBranchState", () => {
  const state = worktreeBranchState([worktree({ branch: "feature" })])

  test("changes when a worktree is removed, switches branch, gains edits or starts an operation", () => {
    expect(worktreeBranchState([])).not.toBe(state)
    expect(worktreeBranchState([worktree({ branch: "other" })])).not.toBe(state)
    expect(
      worktreeBranchState([worktree({ branch: "feature", changedFiles: 1 })]),
    ).not.toBe(state)
    expect(
      worktreeBranchState([
        worktree({ branch: "feature", pendingOperation: "rebase" }),
      ]),
    ).not.toBe(state)
  })

  test("ignores commits, untracked files and further edits", () => {
    expect(
      worktreeBranchState([
        worktree({ branch: "feature", head: "b", untrackedFiles: 3 }),
      ]),
    ).toBe(state)
    expect(
      worktreeBranchState([worktree({ branch: "feature", changedFiles: 4 })]),
    ).toBe(
      worktreeBranchState([worktree({ branch: "feature", changedFiles: 1 })]),
    )
  })
})

describe("visibleChipCount", () => {
  const chips = (labels: string[]) => rowChips(displayRefs(labels))

  test("shows everything that fits", () => {
    expect(
      visibleChipCount(chips(["refs/heads/main", "tag: refs/tags/v1"]), 1_000),
    ).toBe(2)
  })

  test("collapses remotes and tags before anything else", () => {
    const all = chips([
      "refs/heads/main",
      "refs/heads/release",
      "refs/remotes/origin/staging",
      "tag: refs/tags/v1.0.0",
    ])
    const shown = all.slice(0, visibleChipCount(all, 200))
    expect(shown.map((chip) => chip.kind)).toEqual(["branch", "branch"])
  })

  test("cuts the last local branch short while its name still reads", () => {
    const all = chips([
      "refs/heads/a-long-branch-name",
      "refs/heads/another-long-branch-name",
      "refs/heads/a-third-long-branch-name",
    ])
    expect(visibleChipCount(all, 330)).toBe(2)
  })

  test("folds the local branches a row has no room to name", () => {
    const all = chips(
      Array.from(
        { length: 25 },
        (_, index) => `refs/heads/a-long-branch-name-${index}`,
      ),
    )
    expect(visibleChipCount(all, 380)).toBe(2)
    expect(visibleChipCount(all, 40)).toBe(1)
  })

  test("cuts the last chip short rather than counting it alone", () => {
    expect(
      visibleChipCount(
        chips(["refs/heads/main", `refs/heads/${"x".repeat(40)}`]),
        210,
      ),
    ).toBe(2)
  })

  test("keeps a stash ahead of the remotes and tags it outranks", () => {
    const refs = displayRefs([
      "refs/heads/main",
      "refs/remotes/origin/staging",
      "tag: refs/tags/v1.0.0",
    ])
    const all = rowChips(refs, [
      {
        base: "a",
        branch: "main",
        date: "",
        message: "set aside",
        name: "stash@{0}",
        sha: "s",
      },
    ])
    const shown = all.slice(0, visibleChipCount(all, 200))
    expect(shown.map((chip) => chip.kind)).toEqual(["branch", "stash"])
  })

  // A chip renders at most as wide as the whole ref group, so counting it above that would fold away chips
  // the row still has room for.
  test("counts a long label at the budget rather than its full length", () => {
    const [long] = rowChips(displayRefs([`refs/heads/${"a".repeat(200)}`]))
    const [fitting] = rowChips(displayRefs([`refs/heads/${"a".repeat(20)}`]))
    expect(chipWidth(long, 460)).toBe(460)
    expect(chipWidth(fitting, 460)).toBeLessThan(460)
    expect(chipWidth(long, 200)).toBe(200)
  })

  test("measures a worktree chip by the branch it shows", () => {
    const branch = `feature/${"a".repeat(30)}`
    const named = worktree({ branch, name: "fix", path: "/projects/fix" })
    const chips = rowChips(
      displayRefs(["refs/heads/main", "refs/remotes/origin/main"], {
        remotes: ["origin"],
      }),
      [],
      [named],
    )
    const [chip] = chips
    expect(chip.kind).toBe("worktree")
    expect(chipWidth(chip, 460)).toBe(
      chipWidth(
        {
          kind: "worktree",
          worktree: worktree({
            path: `/projects/${"b".repeat(branch.length)}`,
          }),
        },
        460,
      ),
    )
    expect(visibleChipCount(chips, 300)).toBeLessThan(chips.length)
  })

  test("keeps every chip a wide column has room for", () => {
    const refs = displayRefs(
      [
        "HEAD -> refs/heads/main",
        "refs/remotes/origin/main",
        "refs/remotes/origin/other",
      ],
      {
        remotes: ["origin"],
      },
    )
    const stash = (message: string) => ({
      base: "a",
      branch: "main",
      date: "",
      message,
      name: "stash@{0}",
      sha: "s",
    })
    const shown = rowChips(refs, [stash("set aside")])
    // A label past the budget takes the whole group, so the remote folds rather than pushing the subject out.
    const crowded = rowChips(refs, [stash("a".repeat(400))])
    expect(visibleChipCount(shown, 460)).toBe(shown.length)
    expect(visibleChipCount(crowded, 460)).toBe(2)
  })

  test("always shows one chip, however narrow the column is", () => {
    expect(
      visibleChipCount(
        chips(["refs/remotes/origin/a-very-long-remote-branch-name"]),
        10,
      ),
    ).toBe(1)
  })
})

describe("splitRefLabel", () => {
  test("keeps a short label whole", () => {
    expect(splitRefLabel("main")).toEqual({ start: "main", end: "" })
  })

  test("keeps a label of exactly the tail length whole", () => {
    expect(splitRefLabel("release1")).toEqual({ start: "release1", end: "" })
  })

  test("splits a longer label into a head and an eight character tail", () => {
    expect(splitRefLabel("feature/authentication")).toEqual({
      start: "feature/authen",
      end: "tication",
    })
  })
})

describe("isCurrentCheckout", () => {
  test("matches a detached HEAD and a HEAD pointing at a branch", () => {
    expect(isCurrentCheckout(["HEAD"])).toBe(true)
    expect(
      isCurrentCheckout([
        "refs/remotes/origin/main",
        "HEAD -> refs/heads/main",
      ]),
    ).toBe(true)
  })

  test("does not match a branch that merely starts with HEAD", () => {
    expect(
      isCurrentCheckout(["refs/heads/HEADER", "refs/remotes/origin/HEAD"]),
    ).toBe(false)
  })
})

describe("relativeDate", () => {
  test("returns the original value when it is not a date", () => {
    expect(relativeDate("not a date")).toBe("not a date")
  })

  test("formats dates in the narrow style", () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000).toISOString()
    const expected = new Intl.RelativeTimeFormat(undefined, {
      numeric: "auto",
      style: "narrow",
    }).format(-2, "hour")
    expect(relativeDate(twoHoursAgo, "narrow")).toBe(expected)
  })
})

describe("fitGraphWidth", () => {
  test("falls back to the minimum width for a single lane history", () => {
    expect(fitGraphWidth(linear)).toBe(GRAPH_MIN_WIDTH)
  })

  test("fits compact lanes with a smaller gutter and minimum", () => {
    const laneWidth = LANE_WIDTH / 2
    expect(fitGraphWidth(linear, laneWidth)).toBe(23)
    expect(fitGraphWidth([{ ...commit("a"), laneCount: 4 }], laneWidth)).toBe(
      37,
    )
  })

  test("covers the widest lane count seen across the commits", () => {
    expect(
      fitGraphWidth([
        { ...commit("a"), laneCount: 3 },
        { ...commit("b"), laneCount: 9 },
        { ...commit("c"), laneCount: 2 },
      ]),
    ).toBe(18 + 9 * 14)
  })

  test("covers lanes that only appear as parent or incoming lanes", () => {
    expect(
      fitGraphWidth([{ ...commit("a"), parentLanes: [4], incomingLanes: [6] }]),
    ).toBe(18 + 7 * 14)
  })

  test("clamps a very wide history to the maximum width", () => {
    expect(fitGraphWidth([{ ...commit("a"), laneCount: 200 }])).toBe(
      GRAPH_MAX_WIDTH,
    )
  })
})

describe("graphChunks", () => {
  test("lists every block that holds a mounted row", () => {
    expect(graphChunks(0, GRAPH_CHUNK_ROWS - 1)).toEqual([0])
    expect(graphChunks(GRAPH_CHUNK_ROWS - 1, 2 * GRAPH_CHUNK_ROWS)).toEqual([
      0, 1, 2,
    ])
  })
})

describe("graphChunk", () => {
  const measured = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      end: GRAPH_HEADER_HEIGHT + (index + 1) * 32,
      index,
      start: GRAPH_HEADER_HEIGHT + index * 32,
    }))

  test("spans its block and draws the rows whose lines reach into it", () => {
    const chunk = graphChunk(1, measured(3 * GRAPH_CHUNK_ROWS))
    expect(chunk.top).toBe(GRAPH_HEADER_HEIGHT + GRAPH_CHUNK_ROWS * 32)
    expect(chunk.height).toBe(GRAPH_CHUNK_ROWS * 32)
    expect(chunk.items.map(({ index }) => index)).toEqual(
      Array.from(
        { length: GRAPH_CHUNK_ROWS + 4 },
        (_, index) => GRAPH_CHUNK_ROWS - 2 + index,
      ),
    )
  })

  test("ends at the last row", () => {
    const chunk = graphChunk(1, measured(GRAPH_CHUNK_ROWS + 5))
    expect(chunk.height).toBe(5 * 32)
    expect(chunk.items.at(-1)?.index).toBe(GRAPH_CHUNK_ROWS + 4)
  })

  test("starts at the first row", () => {
    const chunk = graphChunk(0, measured(GRAPH_CHUNK_ROWS + 5))
    expect(chunk.top).toBe(GRAPH_HEADER_HEIGHT)
    expect(chunk.items[0].index).toBe(0)
  })

  test("reads entries a sparse view has not materialised", () => {
    const view = new Proxy(new Array(4), {
      get: (target, property, receiver) =>
        property === "length" ? 4
        : typeof property === "string" && /^\d+$/.test(property) ?
          measured(4)[Number(property)]
        : Reflect.get(target, property, receiver),
    })
    expect(graphChunk(0, view).items.map(({ index }) => index)).toEqual([
      0, 1, 2, 3,
    ])
  })
})

describe("persistedSelectionRange", () => {
  test("treats an empty persisted selection as restored without indexing it", () => {
    expect(persistedSelectionRange([], [], true)).toBeNull()
  })

  test("waits for streaming commits before abandoning unavailable hashes", () => {
    expect(
      persistedSelectionRange([commit("a")], ["missing"], true),
    ).toBeUndefined()
    expect(
      persistedSelectionRange([commit("a")], ["missing"], false),
    ).toBeNull()
  })

  test("restores both endpoints after every selected commit arrives", () => {
    expect(persistedSelectionRange(linear, ["a", "c"], true)).toEqual({
      anchorHash: "a",
      focusHash: "c",
    })
  })

  test("completes an unresolved selection with hashes ready to clear", () => {
    expect(
      persistedSelectionRestore([commit("a")], ["missing"], false),
    ).toEqual({ range: null, selectedCommitHashes: [] })
  })
})

describe("persistedSelectionHashes", () => {
  test("stores only the endpoints of a commit range", () => {
    expect(
      persistedSelectionHashes({ anchorHash: "a", focusHash: "z" }),
    ).toEqual(["a", "z"])
    expect(
      persistedSelectionHashes({ anchorHash: "a", focusHash: "a" }),
    ).toEqual(["a"])
    expect(persistedSelectionHashes(null)).toEqual([])
  })
})

describe("persistedGraphPanelParams", () => {
  test("stores collapsing, details and only explicit column sizing as user preferences", () => {
    expect(
      persistedGraphPanelParams("git-nav", "/projects/git-nav", [], {
        collapseUnmarked: true,
        columnWidths: {},
        detailsExpanded: false,
      }),
    ).toEqual({
      name: "git-nav",
      path: "/projects/git-nav",
      selectedCommitHashes: [],
      userPreferences: { collapseUnmarked: true, detailsExpanded: false },
    })
    expect(
      persistedGraphPanelParams("git-nav", "/projects/git-nav", ["a"], {
        collapseUnmarked: false,
        columnWidths: { subject: 300 },
        detailsExpanded: true,
      }).userPreferences,
    ).toEqual({
      collapseUnmarked: false,
      columnWidths: { subject: 300 },
      detailsExpanded: true,
    })
  })
})

describe("unpushedHashes with other remotes", () => {
  test("counts a commit as pushed when a configured remote reaches it", () => {
    const commits = [
      commit("a", ["b"], ["refs/heads/main"]),
      commit("b", ["c"], ["refs/remotes/upstream/main"]),
      commit("c"),
    ]
    expect([...unpushedHashes(commits, ["origin", "upstream"])]).toEqual(["a"])
  })

  test("ignores a remote ref whose remote is no longer configured", () => {
    const commits = [commit("a", ["b"], ["refs/remotes/pr/110"]), commit("b")]
    expect([...unpushedHashes(commits, ["origin"])]).toEqual(["a", "b"])
  })

  test("keeps a branch ending in /HEAD", () => {
    const refs = ["refs/remotes/origin/release/HEAD"]
    expect(displayRefs(refs)[0]).toMatchObject({
      kind: "remote",
      label: "origin/release/HEAD",
    })
    expect([...unpushedHashes([commit("a", [], refs)])]).toEqual([])
  })

  test("ignores a local branch named like a remote ref", () => {
    const commits = [
      commit("a", ["b"], ["refs/heads/upstream/main"]),
      commit("b"),
    ]
    expect([...unpushedHashes(commits, ["origin", "upstream"])]).toEqual([
      "a",
      "b",
    ])
  })
})

describe("unpushedHashes", () => {
  test("marks commits above the remote ref", () => {
    const commits = [
      commit("a", ["b"]),
      commit("b", ["c"], ["refs/heads/main"]),
      commit("c", ["d"], ["refs/remotes/origin/main"]),
      commit("d"),
    ]

    expect([...unpushedHashes(commits)]).toEqual(["a", "b"])
  })

  test("treats a branch without a remote ref as entirely unpushed", () => {
    expect([...unpushedHashes(linear)]).toEqual(["a", "b", "c", "d"])
  })

  test("carries the remote through a merge to both parents", () => {
    const commits = [
      commit("merge", ["a", "x"], ["refs/remotes/origin/main"]),
      commit("a", ["base"]),
      commit("x", ["base"]),
      commit("base"),
    ]

    expect([...unpushedHashes(commits)]).toEqual([])
  })

  test("keeps a side branch unpushed when only the trunk is on the remote", () => {
    const commits = [
      commit("side", ["base"]),
      commit("trunk", ["base"], ["refs/remotes/origin/main"]),
      commit("base"),
    ]

    expect([...unpushedHashes(commits)]).toEqual(["side"])
  })

  test("ignores tags and local branches that shadow a remote name", () => {
    const commits = [
      commit("a", ["b"], ["tag: refs/tags/v1"]),
      commit("b", [], ["HEAD -> refs/remotes/origin/main"]),
    ]

    expect([...unpushedHashes(commits)]).toEqual(["a"])
  })
})

describe("branch sync", () => {
  const sync = (overrides: Partial<BranchSync> = {}): BranchSync => ({
    branch: "feature",
    upstream: "origin/feature",
    ahead: 0,
    behind: 0,
    isGone: false,
    ...overrides,
  })
  const ref = (value: BranchSync | null) =>
    displayRefs(["refs/heads/feature"], {
      branchSync: value ? new Map([[value.branch, value]]) : undefined,
    })[0]

  test("attaches sync state to local branches only", () => {
    const refs = displayRefs(
      ["refs/heads/main", "refs/remotes/origin/staging", "tag: refs/tags/v1"],
      {
        branchSync: new Map([["main", sync({ branch: "main" })]]),
      },
    )
    expect(refs.map((entry) => entry.sync?.branch ?? null)).toEqual([
      "main",
      null,
      null,
    ])
  })

  test("separates standalone remote refs from local branches and tags", () => {
    const refs = displayRefs([
      "refs/heads/main",
      "refs/remotes/origin/staging",
      "tag: refs/tags/v1",
    ])
    expect(refs.map((ref) => ref.kind)).toEqual(["branch", "remote", "tag"])
  })

  test("shows no counts when a branch matches its upstream", () => {
    const synced = ref(sync())
    expect(remoteState(synced)).toBe("synced")
    expect(syncCounts(synced)).toBe(null)
    expect(syncDescription(synced)).toBe("In sync with origin/feature")
  })

  test("counts commits in each direction", () => {
    expect(syncCounts(ref(sync({ ahead: 3 })))).toBe("↑3")
    expect(syncCounts(ref(sync({ behind: 2 })))).toBe("↓2")
    const diverged = ref(sync({ ahead: 3, behind: 2 }))
    expect(remoteState(diverged)).toBe("pushed")
    expect(syncCounts(diverged)).toBe("↑3 ↓2")
    expect(syncDescription(diverged)).toBe("origin/feature: 3 ahead, 2 behind")
  })

  test("separates a branch that was never pushed from one whose upstream is gone", () => {
    const unpushed = ref(sync({ upstream: null }))
    expect(remoteState(unpushed)).toBe(null)
    expect(syncDescription(unpushed)).toBe("Not pushed to a remote")
    const gone = ref(sync({ isGone: true }))
    expect(remoteState(gone)).toBe("gone")
    expect(syncCounts(gone)).toBe(null)
    expect(syncDescription(gone)).toBe("Upstream gone from the remote")
  })

  test("does not call a branch unpushed when its remote copy sits on the same commit", () => {
    const [paired] = displayRefs(
      ["refs/heads/feature", "refs/remotes/origin/feature"],
      { branchSync: new Map([["feature", sync({ upstream: null })]]) },
    )
    expect(remoteState(paired)).toBe("synced")
    expect(syncDescription(paired)).toBe(
      "Same commit as origin/feature, no upstream set",
    )
  })

  test("does not call a branch with a pull request unpushed", () => {
    const [requested] = displayRefs(["refs/heads/feature"], {
      branchSync: new Map([["feature", sync({ upstream: null })]]),
      pullRequests: indexPullRequests([
        {
          branch: "feature",
          remote: "origin",
          host: "github.com",
          repository: "octocat/hello-world",
          movedOnRefs: [],
          number: 12,
          state: "open",
          title: "Add the thing",
          url: "https://github.com/octocat/hello-world/pull/12",
        },
      ]),
    })
    expect(remoteState(requested)).toBe(null)
    expect(syncDescription(requested)).toBe("No upstream set")
  })

  test("claims no remote for a branch that tracks another local branch", () => {
    const stacked = ref(sync({ ahead: 1, upstream: "main" }))
    expect(remoteState(stacked)).toBe(null)
    expect(syncCounts(stacked)).toBe("↑1")
    const orphaned = ref(sync({ isGone: true, upstream: "main" }))
    expect(remoteState(orphaned)).toBe(null)
    expect(syncDescription(orphaned)).toBe("Upstream main is gone")
  })

  test("shows no cloud on a branch that tracks the default branch under another name", () => {
    const tracking = (
      branch: string,
      upstream: string,
      overrides: Partial<BranchSync> = {},
    ) =>
      displayRefs([`refs/heads/${branch}`], {
        branchSync: new Map([
          [branch, sync({ branch, upstream, ...overrides })],
        ]),
        defaultBranch: "refs/remotes/origin/main",
      })[0]
    const started = tracking("x", "origin/main", { ahead: 2 })
    expect(remoteState(started)).toBe(null)
    expect(syncCounts(started)).toBe("↑2")
    expect(syncDescription(started)).toBe("origin/main: 2 ahead")
    expect(remoteState(tracking("x", "origin/main", { isGone: true }))).toBe(
      "gone",
    )
    expect(remoteState(tracking("x", "origin/y"))).toBe("synced")
    expect(remoteState(tracking("main", "origin/main"))).toBe("synced")
  })

  test("leaves the default branch its own chip beside a branch started from it", () => {
    const labels = (refs: string[]) =>
      displayRefs(["refs/remotes/origin/main", ...refs], {
        branchSync: new Map([
          ["x", sync({ branch: "x", upstream: "origin/main" })],
        ]),
        defaultBranch: "refs/remotes/origin/main",
      }).map((ref) => ref.label)
    expect(labels(["refs/heads/x"])).toEqual(["x", "origin/main"])
    expect(labels(["refs/heads/x", "refs/heads/main"])).toEqual(["x", "main"])
  })

  test("marks a remote branch as being on the remote", () => {
    const [remote] = displayRefs(["refs/remotes/origin/feature"])
    expect(remoteState(remote)).toBe("pushed")
  })

  test("claims no remote for a ref whose remote is not configured", () => {
    const [orphaned] = displayRefs(["refs/remotes/pr/110"], {
      remotes: ["origin"],
    })
    expect(remoteState(orphaned)).toBe(null)
  })

  test("reports no state without sync data", () => {
    expect(remoteState(ref(null))).toBe(null)
    expect(syncCounts(ref(null))).toBe(null)
    expect(syncDescription(ref(null))).toBe(null)
  })
})

describe("branch pull requests", () => {
  const pullRequest = (
    overrides: Partial<BranchPullRequest> = {},
  ): BranchPullRequest => ({
    branch: "feature",
    remote: "origin",
    host: "github.com",
    repository: "octocat/hello-world",
    movedOnRefs: [],
    number: 12,
    state: "open",
    title: "Add the thing",
    url: "https://github.com/octocat/hello-world/pull/12",
    ...overrides,
  })
  const pullRequests = (...entries: BranchPullRequest[]) =>
    indexPullRequests(entries)

  test("marks the branch a pull request was raised from", () => {
    const refs = displayRefs(
      ["refs/heads/feature", "refs/remotes/origin/feature"],
      {
        pullRequests: pullRequests(pullRequest()),
      },
    )
    expect(pullRequestLabel(refs[0])).toBe("#12")
    expect(pullRequestDescription(refs[0].pullRequests[0])).toBe(
      "github.com/octocat/hello-world#12 Open · Add the thing",
    )
  })

  test("drops a closed pull request from the refs that have moved on from it", () => {
    const refs = (movedOnRefs: string[]) =>
      displayRefs(["refs/heads/feature"], {
        pullRequests: pullRequests(
          pullRequest({ state: "merged", movedOnRefs }),
        ),
      }).concat(
        displayRefs(["refs/remotes/origin/feature"], {
          pullRequests: pullRequests(
            pullRequest({ state: "merged", movedOnRefs }),
          ),
        }),
      )
    expect(refs(["refs/heads/feature"]).map(pullRequestLabel)).toEqual([
      null,
      "#12",
    ])
    expect(refs(["refs/remotes/origin/feature"]).map(pullRequestLabel)).toEqual(
      ["#12", null],
    )
  })

  test("marks a branch that only exists on a remote", () => {
    const refs = displayRefs(["refs/remotes/origin/feature"], {
      pullRequests: pullRequests(pullRequest({ state: "draft" })),
    })
    expect(pullRequestLabel(refs[0])).toBe("#12")
    expect(pullRequestDescription(refs[0].pullRequests[0])).toBe(
      "github.com/octocat/hello-world#12 Draft · Add the thing",
    )
  })

  test("marks a branch through the differently named upstream it consumed", () => {
    const refs = displayRefs(
      ["refs/heads/local", "refs/remotes/origin/feature"],
      {
        branchSync: new Map([
          [
            "local",
            {
              branch: "local",
              upstream: "origin/feature",
              ahead: 0,
              behind: 0,
              isGone: false,
            },
          ],
        ]),
        pullRequests: pullRequests(pullRequest()),
      },
    )
    expect(refs.map((ref) => [ref.label, ref.remote])).toEqual([
      ["local", "origin"],
    ])
    expect(pullRequestLabel(refs[0])).toBe("#12")
  })

  test("leaves tags and unrelated branches unmarked", () => {
    const refs = displayRefs(["refs/heads/main", "tag: refs/tags/v1"], {
      pullRequests: pullRequests(pullRequest()),
    })
    expect(refs.map(pullRequestLabel)).toEqual([null, null])
  })

  test("keeps same-named branches on different remotes separate", () => {
    const origin = pullRequest()
    const upstream = pullRequest({
      remote: "upstream",
      repository: "upstream/hello-world",
      number: 42,
      url: "https://github.com/upstream/hello-world/pull/42",
    })
    const refs = displayRefs(
      ["refs/remotes/origin/feature", "refs/remotes/upstream/feature"],
      {
        pullRequests: pullRequests(origin, upstream),
        remotes: ["origin", "upstream"],
      },
    )
    expect(refs.map((ref) => ref.pullRequests)).toEqual([[origin], [upstream]])
  })

  test("keeps every PR destination attached to its actual head remote", () => {
    const upstream = pullRequest({
      remote: "fork",
      repository: "upstream/hello-world",
    })
    const fork = pullRequest({ remote: "fork" })
    const [ref] = displayRefs(["refs/heads/local"], {
      branchSync: new Map([
        [
          "local",
          {
            branch: "local",
            upstream: "fork/feature",
            ahead: 1,
            behind: 0,
            isGone: false,
          },
        ],
      ]),
      pullRequests: pullRequests(upstream, fork),
      remotes: ["fork", "upstream"],
    })
    expect(ref.pullRequests).toEqual([upstream, fork])
    expect(ref.pullRequests.map(pullRequestDescription)).toEqual([
      "github.com/upstream/hello-world#12 Open · Add the thing",
      "github.com/octocat/hello-world#12 Open · Add the thing",
    ])
  })

  test("does not guess a head remote for an ambiguous untracked branch", () => {
    const [ref] = displayRefs(["refs/heads/feature"], {
      pullRequests: pullRequests(
        pullRequest(),
        pullRequest({
          remote: "fork",
          url: "https://github.com/fork/hello-world/pull/12",
        }),
      ),
      remotes: ["origin", "fork"],
    })
    expect(ref.pullRequests).toEqual([])
  })

  test("marks an untracked branch when remote aliases have the same PR URLs", () => {
    const first = pullRequest()
    const second = pullRequest({
      number: 42,
      url: "https://github.com/octocat/hello-world/pull/42",
    })
    const [ref] = displayRefs(["refs/heads/feature"], {
      pullRequests: pullRequests(
        first,
        second,
        { ...second, remote: "fork" },
        { ...first, remote: "fork" },
      ),
      remotes: ["origin", "fork"],
    })
    expect(ref.pullRequests).toEqual([first, second])
  })

  test("leaves an untracked branch unmarked when remote PR lists only overlap", () => {
    const first = pullRequest()
    const second = pullRequest({
      number: 42,
      url: "https://github.com/octocat/hello-world/pull/42",
    })
    const [ref] = displayRefs(["refs/heads/feature"], {
      pullRequests: pullRequests(first, second, { ...first, remote: "fork" }),
      remotes: ["origin", "fork"],
    })
    expect(ref.pullRequests).toEqual([])
  })

  test("preserves PRs for aliases of the same head remote", () => {
    const origin = pullRequest()
    const alias = pullRequest({ remote: "fork" })
    const refs = displayRefs(
      ["refs/remotes/origin/feature", "refs/remotes/fork/feature"],
      {
        pullRequests: pullRequests(origin, alias),
        remotes: ["origin", "fork"],
      },
    )
    expect(refs.map((ref) => ref.pullRequests)).toEqual([[origin], [alias]])
  })

  test("counts the number towards the width a chip needs", () => {
    const [marked] = rowChips(
      displayRefs(["refs/heads/feature"], {
        pullRequests: pullRequests(pullRequest()),
      }),
    )
    const [plain] = rowChips(displayRefs(["refs/heads/feature"]))
    expect(chipWidth(marked, 460)).toBeGreaterThan(chipWidth(plain, 460))
  })

  test("counts each PR badge towards the width a chip needs", () => {
    const first = pullRequest()
    const second = pullRequest({
      repository: "upstream/hello-world",
      number: 42,
    })
    const [single] = rowChips(
      displayRefs(["refs/remotes/origin/feature"], {
        pullRequests: pullRequests(first),
      }),
    )
    const [multiple] = rowChips(
      displayRefs(["refs/remotes/origin/feature"], {
        pullRequests: pullRequests(first, second),
      }),
    )
    expect(chipWidth(multiple, 460)).toBeGreaterThan(chipWidth(single, 460))
  })
})

describe("branchesContaining", () => {
  const branched = [
    commit("a", ["b"], ["refs/heads/topic"]),
    commit("b", ["c"], ["refs/heads/main"]),
    commit("c", ["d"]),
    commit("d"),
  ]

  test("finds every branch whose tip still reaches the selected commit", () => {
    expect(
      branchesContaining(branched, 2).map((entry) => entry.branch),
    ).toEqual(["main", "topic"])
  })

  test("ignores branches that cannot reach the selected commit", () => {
    expect(
      branchesContaining(branched, 0).map((entry) => entry.branch),
    ).toEqual(["topic"])
  })

  test("ignores a branch on an unrelated line of history", () => {
    const forked = [
      commit("a", ["c"], ["refs/heads/topic"]),
      commit("x", ["c"], ["refs/heads/other"]),
      commit("c"),
    ]

    expect(branchesContaining(forked, 0).map((entry) => entry.branch)).toEqual([
      "topic",
    ])
  })

  test("finds a branch whose merge tip reaches the selection through its second parent", () => {
    const mergedTip = [
      commit("merge", ["side", "selected"], ["refs/heads/topic"]),
      commit("side", ["base"]),
      commit("selected", ["base"]),
      commit("base"),
    ]

    expect(
      branchesContaining(mergedTip, 2).map((entry) => entry.branch),
    ).toEqual(["topic"])
  })
})

describe("ref kinds", () => {
  test("separates local branches, remote branches and tags", () => {
    const [local] = displayRefs(["refs/heads/main"])
    const [remote] = displayRefs(["refs/remotes/origin/release"])
    const [tag] = displayRefs(["tag: refs/tags/v1.0.0"])

    expect(local.kind).toBe("branch")
    expect(remote.kind).toBe("remote")
    expect(tag.kind).toBe("tag")
  })

  test("carries the ref kind into the selection", () => {
    const [tag] = displayRefs(["tag: refs/tags/v1.0.0"])

    expect(refSelection(tag, "abc")).toEqual({
      kind: "tag",
      ref: tag,
      sha: "abc",
    })
  })
})

describe("commitSelection", () => {
  test("reports the branches that can carry the selected range", () => {
    const branched = [
      commit("a", ["b"], ["refs/heads/topic"]),
      commit("b", ["c"], ["refs/heads/main"]),
      commit("c"),
    ]

    expect(
      commitSelection(branched, 1, 1)?.branches.map((entry) => entry.branch),
    ).toEqual(["main", "topic"])
  })
})

describe("unpushedLanes", () => {
  function laned(
    hash: string,
    parents: string[],
    lane: number,
    parentLanes: number[],
    activeLanes: boolean[],
    refs: string[] = [],
  ) {
    return { ...commit(hash, parents, refs), lane, parentLanes, activeLanes }
  }

  test("shades a lane on the rows it only passes through", () => {
    const commits = [
      laned("a", ["c"], 0, [0], [true]),
      laned("b", ["c"], 1, [1], [true, true], ["refs/remotes/origin/pushed"]),
      laned("c", [], 0, [], []),
    ]

    const masks = unpushedLanes(commits, unpushedHashes(commits))

    expect(masks[0]).toBe(0b1)
    expect(masks[1]).toBe(0b1)
  })

  test("leaves a pushed lane alone", () => {
    const commits = [
      laned("a", ["c"], 0, [0], [true], ["refs/remotes/origin/main"]),
      laned("b", ["c"], 1, [1], [true, true]),
      laned("c", [], 0, [], []),
    ]

    const masks = unpushedLanes(commits, unpushedHashes(commits))

    expect(masks[0]).toBe(0)
    expect(masks[1]).toBe(0b10)
  })
})

describe("parentEdgeColor", () => {
  const mergeCommit = {
    ...commit("m", ["f", "g"]),
    lane: 3,
    parentLanes: [3, 4],
  }

  test("keeps the commit colour on the line it continues", () => {
    expect(parentEdgeColor(mergeCommit, 0, 3)).toBe(laneColor(3))
  })

  test("gives a merged branch the colour of the lane it lands on", () => {
    expect(parentEdgeColor(mergeCommit, 1, 4)).toBe(laneColor(4))
  })

  test("follows a merged branch that bends into another lane", () => {
    expect(parentEdgeColor(mergeCommit, 1, 1)).toBe(laneColor(1))
  })
})

describe("startsLane", () => {
  function laned(
    hash: string,
    lane: number,
    parentLanes: number[],
    activeLanes: boolean[],
  ) {
    return { ...commit(hash), lane, parentLanes, activeLanes }
  }

  // A merge whose second parent is already awaited by a lane running down the graph joins that lane.
  const joining = [
    laned("above", 4, [4], [true, true, true, true, true]),
    laned("merge", 4, [4, 3], [true, true, true, true, true]),
    laned("parent", 3, [3], [true, true, true, true]),
  ]

  test("counts the lane a commit continues on", () => {
    expect(startsLane(joining, 1, 4)).toBe(true)
  })

  test("leaves a lane that was already carrying a line to the commit that opened it", () => {
    expect(startsLane(joining, 1, 3)).toBe(false)
  })

  test("counts a lane a merge opens for the branch it brings in", () => {
    const opening = [
      laned("above", 4, [4], [false, false, false, false, true]),
      laned("merge", 4, [4, 3], [false, false, false, true, true]),
    ]

    expect(startsLane(opening, 1, 3)).toBe(true)
  })

  test("counts a parent lane reused after it reaches the merge", () => {
    const reused = [
      laned("above", 1, [1], [false, true, true]),
      { ...laned("merge", 0, [0, 1], [true, true]), incomingLanes: [1, 2] },
      laned("parent", 1, [1], [true, true]),
    ]

    expect(startsLane(reused, 1, 1)).toBe(true)
  })

  test("leaves a joined lane with the state of the line it belongs to", () => {
    const masks = unpushedLanes(joining, new Set(["merge"]))

    expect(masks[1] & 0b1000).toBe(0)
    expect(masks[1] & 0b10000).not.toBe(0)
  })
})

describe("chipsContainSelectedRef", () => {
  const [shown, hidden] = displayRefs(["refs/heads/main", "refs/heads/feature"])
  const overflow = rowChips([hidden])

  test("matches a selected ref in the overflow by identity", () => {
    expect(
      chipsContainSelectedRef(overflow, "a", { ref: { ...hidden }, sha: "a" }),
    ).toBe(true)
  })

  test("does not mark overflow when the selected ref is shown", () => {
    expect(
      chipsContainSelectedRef(overflow, "a", { ref: shown, sha: "a" }),
    ).toBe(false)
  })

  test("does not match a selected ref on another commit", () => {
    expect(
      chipsContainSelectedRef(overflow, "a", { ref: hidden, sha: "b" }),
    ).toBe(false)
  })

  test("does not mark overflow without a selected ref", () => {
    expect(chipsContainSelectedRef(overflow, "a", null)).toBe(false)
  })

  test("ignores stash and worktree chips", () => {
    const overflow = rowChips(
      [],
      [
        {
          base: "a",
          branch: hidden.branch,
          date: "",
          message: hidden.label,
          name: hidden.label,
          sha: "a",
        },
      ],
      [worktree({ name: hidden.label })],
    )
    expect(
      chipsContainSelectedRef(overflow, "a", { ref: hidden, sha: "a" }),
    ).toBe(false)
  })

  test("distinguishes ref kinds and remotes", () => {
    const [tag] = displayRefs(["tag: refs/tags/feature"])
    expect(chipsContainSelectedRef(overflow, "a", { ref: tag, sha: "a" })).toBe(
      false,
    )
    const [remote] = displayRefs(["refs/remotes/origin/feature"], {
      remotes: ["origin"],
    })
    expect(
      chipsContainSelectedRef(rowChips([remote]), "a", {
        ref: { ...remote, remote: "upstream" },
        sha: "a",
      }),
    ).toBe(false)
  })
})

describe("chipLabel", () => {
  test("names a worktree chip by its branch, or its folder when detached", () => {
    expect(
      chipLabel({
        kind: "worktree",
        worktree: worktree({ branch: "feat/x", path: "/projects/fix" }),
      }),
    ).toBe("feat/x")
    expect(
      chipLabel({
        kind: "worktree",
        worktree: worktree({ path: "/projects/fix" }),
      }),
    ).toBe("fix")
  })
})

describe("chipDescription", () => {
  test("spells out a branch's checkout, worktree, pull request and sync markers", () => {
    const [ref] = displayRefs(["HEAD -> refs/heads/feature"], {
      branchSync: new Map([
        [
          "feature",
          {
            branch: "feature",
            upstream: "origin/feature",
            ahead: 2,
            behind: 0,
            isGone: false,
          },
        ],
      ]),
      pullRequests: indexPullRequests([
        {
          branch: "feature",
          remote: "origin",
          host: "github.com",
          repository: "org/app",
          movedOnRefs: [],
          number: 7,
          state: "draft",
          title: "Feature",
          url: "https://github.com/org/app/pull/7",
        },
      ]),
      worktrees: [
        worktree({
          branch: "feature",
          changedFiles: 1,
          isCurrent: true,
          name: "app",
          pendingOperation: "rebase",
        }),
      ],
    })
    expect(chipDescription({ kind: "branch", ref })).toBe(
      "Currently checked out. app is the worktree shown here. Currently rebasing. 1 changed. Pull request #7 Draft. origin/feature: 2 ahead",
    )
  })

  test("describes nothing for a chip that draws only its name", () => {
    const [branch, tag] = displayRefs([
      "refs/heads/feature",
      "tag: refs/tags/v1",
    ])
    expect(chipDescription({ kind: "branch", ref: branch })).toBe(null)
    expect(chipDescription({ kind: "tag", ref: tag })).toBe(null)
    expect(
      chipDescription({
        kind: "stash",
        entry: {
          base: null,
          branch: "feature",
          date: "2026-01-01",
          message: "Saved",
          name: "stash@{0}",
          sha: "s",
        },
        occurrence: 0,
      }),
    ).toBe(null)
  })

  test("describes sync state only when the entry draws it", () => {
    const description = (upstream: string | null, ahead = 0, isGone = false) =>
      chipDescription({
        kind: "branch",
        ref: displayRefs(["refs/heads/feature"], {
          branchSync: new Map([
            [
              "feature",
              { branch: "feature", upstream, ahead, behind: 0, isGone },
            ],
          ]),
        })[0],
      })
    expect(description(null)).toBe(null)
    expect(description("main")).toBe(null)
    expect(description("main", 0, true)).toBe(null)
    expect(description("main", 1)).toBe("main: 1 ahead")
    expect(description("origin/feature")).toBe("In sync with origin/feature")
  })

  test("describes a worktree by what its name leaves out", () => {
    const description = (overrides: Partial<RowWorktree>) =>
      chipDescription({ kind: "worktree", worktree: worktree(overrides) })
    expect(description({ changedFiles: 2 })).toBe("Not on a branch. 2 changed")
    const checkout = { branch: "stray", name: "checkout" }
    expect(description(checkout)).toBe("Checked out at checkout")
    expect(description({ ...checkout, isCurrent: true })).toBe(
      "checkout is the worktree shown here",
    )
    expect(description({ branch: "wt" })).toBe("Checked-out worktree")
    expect(description({ branch: "wt", isCurrent: true })).toBe("Shown here")
  })
})

const stashEntry = {
  base: null,
  branch: "feature",
  date: "2026-01-01",
  message: "Saved",
  name: "stash@{0}",
  sha: "s",
}

describe("chipStatus", () => {
  const pullRequest = {
    branch: "feature",
    remote: "origin",
    host: "github.com",
    repository: "org/app",
    movedOnRefs: [],
    number: 7,
    state: "open" as const,
    title: "Feature",
    url: "https://github.com/org/app/pull/7",
  }
  const sync = (branch: string, ahead: number) => ({
    branch,
    upstream: `origin/${branch}`,
    ahead,
    behind: 0,
    isGone: false,
  })

  test("spells out a branch's badges but the worktree its name mentions", () => {
    const [feature, other] = displayRefs(
      ["HEAD -> refs/heads/feature", "refs/heads/other"],
      {
        branchSync: new Map([
          ["feature", sync("feature", 2)],
          ["other", sync("other", 0)],
        ]),
        pullRequests: indexPullRequests([pullRequest]),
        worktrees: [
          worktree({
            branch: "feature",
            isCurrent: true,
            name: "app",
            untrackedFiles: 1,
          }),
          worktree({
            branch: "feature",
            changedFiles: 1,
            name: "side",
            pendingOperation: "rebase",
          }),
          worktree({ branch: "feature", name: "copy" }),
          worktree({ branch: "other", changedFiles: 1, name: "elsewhere" }),
        ],
      },
    )
    expect(chipStatus({ kind: "branch", ref: feature })).toBe(
      "app is the worktree shown here. app: 1 untracked. side: Currently rebasing, 1 changed. Checked out at copy. Pull request #7 Open: Feature. origin/feature: 2 ahead",
    )
    expect(chipStatus({ kind: "branch", ref: other })).toBe(
      "1 changed. In sync with origin/other",
    )
  })

  test("describes what the name of any other chip leaves out", () => {
    const [remote, tag] = displayRefs(
      ["refs/remotes/origin/feature", "tag: refs/tags/v1"],
      { pullRequests: indexPullRequests([pullRequest]) },
    )
    expect(chipStatus({ kind: "remote", ref: remote })).toBe(
      "Pull request #7 Open: Feature",
    )
    expect(chipStatus({ kind: "tag", ref: tag })).toBe(null)
    const status = (overrides: Partial<RowWorktree>) =>
      chipStatus({ kind: "worktree", worktree: worktree(overrides) })
    expect(status({ changedFiles: 2, pendingOperation: "merge" })).toBe(
      "Not on a branch. Currently merging. 2 changed",
    )
    expect(
      status({ branch: "stray", isCurrent: true, untrackedFiles: 1 }),
    ).toBe("wt is the worktree shown here. 1 untracked")
    expect(status({ branch: "wt" })).toBe(null)
    const stash = (entry: Partial<StashEntry>) =>
      chipStatus({
        kind: "stash",
        entry: { ...stashEntry, ...entry },
        occurrence: 0,
      })
    expect(stash({ message: "" })).toBe("On feature")
    expect(stash({ branch: null })).toBe(null)
  })
})

describe("chipAriaLabel", () => {
  test("names a chip by what it shows and where its branch is checked out", () => {
    const refs = displayRefs(
      [
        "HEAD -> refs/heads/main",
        "HEAD -> refs/heads/feature",
        "refs/heads/other",
        "refs/heads/free",
      ],
      {
        worktrees: [
          worktree({ branch: "feature", isCurrent: true }),
          worktree({ branch: "feature", name: "wide" }),
          worktree({ branch: "other", name: "side" }),
        ],
      },
    )
    expect(
      refs.map((ref) => chipAriaLabel({ kind: "branch", ref })).sort(),
    ).toEqual([
      "feature, checked out here and in the wide worktree",
      "free",
      "main, checked out",
      "other, checked out in the side worktree",
    ])
    const stash = (message: string) =>
      chipAriaLabel({
        kind: "stash",
        entry: { ...stashEntry, message },
        occurrence: 0,
      })
    expect(stash("Saved")).toBe("Show the changes in Saved, stash@{0}")
    expect(stash("")).toBe("Show the changes in stash@{0}")
    const checkout = (changedFiles: number) =>
      chipAriaLabel({
        kind: "worktree",
        worktree: worktree({ branch: "stray", changedFiles }),
      })
    expect(checkout(2)).toBe("Show uncommitted changes in stray")
    expect(checkout(0)).toBe("The stray worktree")
  })
})

describe("worktreeTooltipFacts", () => {
  test("shows the worktree shown here", () => {
    expect(
      worktreeTooltipFacts(worktree({ branch: "main", isCurrent: true })),
    ).toEqual(["Shown here"])
  })

  test("omits status for a worktree that is not shown here", () => {
    expect(worktreeTooltipFacts(worktree({ branch: "main" }))).toEqual([])
  })

  test("keeps change counts after the status", () => {
    expect(
      worktreeTooltipFacts(
        worktree({
          branch: "main",
          isCurrent: true,
          changedFiles: 2,
          untrackedFiles: 3,
        }),
      ),
    ).toEqual(["Shown here", "2 changed, 3 untracked"])
  })

  test("keeps detached and pending operation details in order", () => {
    expect(
      worktreeTooltipFacts(
        worktree({ pendingOperation: "rebase", changedFiles: 1 }),
      ),
    ).toEqual(["Not on a branch", "Currently rebasing", "1 changed"])
  })
})

describe("stackParent", () => {
  const DEFAULT = "refs/remotes/origin/main"
  // main moved on after b branched off it; topic sits on b, and an old merged branch lies in main's history.
  const stacked = [
    commit("m2", ["m1"], ["refs/remotes/origin/main", "refs/heads/main"]),
    commit("t2", ["t1"], ["refs/heads/topic"]),
    commit("t1", ["b2"]),
    commit("b2", ["b1"], ["refs/heads/base"]),
    commit("b1", ["m1"]),
    commit("m1", ["m0"], ["refs/heads/old"]),
    commit("m0"),
  ]

  function lookup(commits: Commit[]) {
    const indexes = new Map(
      commits.map((commit, index) => [commit.hash, index]),
    )
    const history = defaultBranchHistory(commits, DEFAULT)
    return (branch: string, sha: string) =>
      stackParent(commits, indexes, history, branch, sha)
  }

  const stackedParent = lookup(stacked)

  test("finds the branch a stacked branch starts on", () => {
    expect(stackedParent("topic", "t2")).toBe("base")
  })

  test("stops at the default branch's history", () => {
    expect(stackedParent("base", "b2")).toBeNull()
  })

  test("needs the default branch in view to tell where its history starts", () => {
    expect(lookup(stacked.slice(1))("topic", "t2")).toBeNull()
  })

  test("skips the local copy of the default branch", () => {
    const onLocalMain = [
      commit("o", ["l"], ["refs/heads/topic"]),
      commit("l", ["r"], ["refs/heads/main"]),
      commit("r", [], ["refs/remotes/origin/main"]),
    ]

    expect(lookup(onLocalMain)("topic", "o")).toBeNull()
  })

  test("stops at branches merged into the default branch", () => {
    const merged = [
      commit("m", ["root", "side"], [DEFAULT]),
      commit("t", ["side"], ["refs/heads/topic"]),
      commit("side", ["root"], ["refs/heads/side"]),
      commit("root"),
    ]

    expect(lookup(merged)("topic", "t")).toBeNull()
  })
})

describe("initials", () => {
  test("takes the first letter of the first two names", () => {
    expect(initials("ada  king lovelace")).toBe("AK")
    expect(initials("Ada")).toBe("A")
    expect(initials("😀 Smile")).toBe("😀S")
    expect(initials("")).toBe("")
  })
})

test("builds a GitHub avatar URL from an account ID", () => {
  expect(githubAvatarUrl(1234)).toBe(
    "https://avatars.githubusercontent.com/u/1234?s=48",
  )
})
