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
  worktrees: [],
}

test.each([
  ["refs/heads/release", "release...topic"],
  ["refs/remotes/upstream/main", "topic"],
])("titles a ref diff against %s as %s", async (baseRef, title) => {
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

  await tabs.openRefDiff(topic, baseRef)

  expect(addPanel).toHaveBeenCalledWith(expect.objectContaining({ title }))
})
