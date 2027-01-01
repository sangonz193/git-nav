import { WORKTREE_REF } from "@workspace/ipc/constants"
import { expect, mock, test } from "bun:test"
import type { DockviewApi } from "dockview-react"

import type { DisplayRef } from "./commit-graph"
import { diffTabs } from "./diff-tabs"

const topic: DisplayRef = {
  branch: "topic",
  checkedOut: false,
  kind: "branch",
  label: "topic",
  pullRequests: [],
  remote: null,
  sync: null,
  tracksDefault: false,
  tracksRemote: false,
  worktrees: [],
}

function setup() {
  const addPanel = mock(
    (options: Parameters<DockviewApi["addPanel"]>[0]) => options.title,
  )
  const tabs = diffTabs({
    containerApi: {
      addPanel,
      getPanel: () => ({ id: "graph" }),
    } as unknown as DockviewApi,
    defaultBranch: "refs/remotes/origin/main",
    name: "repo",
    panel: "graph",
    remotes: ["origin", "upstream"],
    repoPath: "/repo",
  })

  return { addPanel, tabs }
}

test.each([
  ["refs/heads/release", "release...topic"],
  ["refs/remotes/upstream/main", "topic"],
])("titles a ref diff against %s as %s", async (baseRef, title) => {
  const { addPanel, tabs } = setup()
  await tabs.openRefDiff(topic, baseRef)

  expect(addPanel).toHaveBeenCalledWith(expect.objectContaining({ title }))
})

test("compares a worktree with a picked ref from their merge base", () => {
  const { addPanel, tabs } = setup()
  const baseRef = "refs/heads/release"
  const worktree = {
    branch: "topic",
    changedFiles: 1,
    head: "a",
    isCurrent: false,
    name: "topic",
    path: "/topic",
    pendingOperation: null,
    untrackedFiles: 0,
  }

  tabs.openWorktreeDiff(worktree, baseRef)

  expect(addPanel).toHaveBeenCalledWith(
    expect.objectContaining({
      params: expect.objectContaining({
        path: worktree.path,
        baseRef,
        headRef: WORKTREE_REF,
        mergeBase: true,
      }),
      title: "release...Working tree",
    }),
  )
})
