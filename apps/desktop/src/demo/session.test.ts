import { expect, test } from "bun:test"
import { createDemoBackend } from "./backend"
import { fixedSeedAnchor, seedRepository } from "./seed"

test("opens Fieldnotes in the window and persists changes for the current session", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const invoke = createDemoBackend(repo)
  const project = `${repo.path}/.git`
  const startup = { label: "main", active: { project } }
  expect(await invoke("window_session", {})).toEqual(startup)
  expect(await invoke("take_opened_repositories", {})).toEqual([])
  await invoke("clear_window_project", { project })
  expect(await invoke("window_session", {})).toEqual({
    label: "main",
    active: null,
  })
  await invoke("save_window_project", { active: { project } })
  expect(await invoke("window_session", {})).toEqual(startup)
  expect(await createDemoBackend(repo)("window_session", {})).toEqual(startup)
})

test("isolates layouts by client and settings by session", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const invoke = createDemoBackend(repo)
  const project = `${repo.path}/.git`
  const layout = { active: "graph" }
  const setting = { theme: "dark" }
  await invoke("save_project_layout", {
    project,
    clientId: "first",
    layout,
  })
  await invoke("set_setting", { key: "preferences", value: setting })
  layout.active = "diff"
  setting.theme = "light"
  expect(
    await invoke("project_layout", { project, clientId: "first" }),
  ).toEqual({
    path: repo.path,
    layout: { active: "graph" },
  })
  expect(
    await invoke("project_layout", { project, clientId: "second" }),
  ).toEqual({
    path: repo.path,
    layout: null,
  })
  expect(await invoke("settings", {})).toEqual({
    preferences: { theme: "dark" },
  })
  expect(await createDemoBackend(repo)("settings", {})).toEqual({})
})

test("reports that worktrees cannot be opened in an external app", async () => {
  const repo = seedRepository(fixedSeedAnchor)
  const invoke = createDemoBackend(repo)
  await expect(
    invoke("open_worktree", { path: repo.path, target: "vscode" }),
  ).rejects.toThrow(
    "Opening worktrees in other apps isn't available in the browser demo.",
  )
})
