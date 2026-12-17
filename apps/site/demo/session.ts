import type { CommandArgs } from "@workspace/app/lib/ipc"
import type { DemoHandlers } from "./handlers"
import type { ViewedFile } from "@workspace/app/lib/generated/ViewedFile"
import type { DirectoryListing } from "@workspace/app/lib/generated/DirectoryListing"
import type { Project } from "@workspace/app/lib/generated/Project"
import type { OpenedRepository } from "@workspace/app/lib/generated/OpenedRepository"
import type { WindowSession } from "@workspace/app/lib/generated/WindowSession"
import type { JsonValue } from "@workspace/app/lib/generated/serde_json/JsonValue"
import { peel } from "./history"
import { refName, worktreeAt, type Repository } from "./repository"

type ProjectArgs = CommandArgs<"project_by_id">
type PathArgs = CommandArgs<"open_repository">
type ViewedArgs = CommandArgs<"viewed_files">

export function sessionHandlers(repo: Repository) {
  const id = `${repo.path}/.git`
  const name = repo.path.split("/").at(-1)!
  const projects = new Set([id])
  const settings = new Map<string, JsonValue>()
  const layouts = new Map<string, JsonValue>()
  const comparisons = new Map<string, Map<string, string>>()
  let active: WindowSession["active"] = { project: id }

  function snapshot() {
    return {
      id,
      name,
      path: repo.path,
      worktrees: [...repo.worktrees.values()].map(({ path, head }) => {
        const isDetached = !head.startsWith("refs/heads/")
        return {
          path,
          head: peel(repo, head),
          name: path.split("/").at(-1)!,
          branch: isDetached ? "Detached HEAD" : refName(head),
          isMain: path === repo.path,
          isDetached,
          isLocked: false,
          isPrunable: false,
        }
      }),
    } satisfies Project
  }
  function projectById({ project }: ProjectArgs) {
    if (project !== id) throw new Error("Choose a Git repository.")
    return snapshot()
  }
  function openRepository({ path }: PathArgs) {
    if (!path || !repo.worktrees.has(path))
      throw new Error("Choose a Git repository.")
    projects.add(id)
    return {
      project: id,
      worktree: path === repo.path ? null : path,
    } satisfies OpenedRepository
  }
  function comparisonKey({
    repoPath,
    baseRef,
    headRef,
    mergeBase,
  }: ViewedArgs) {
    worktreeAt(repo, repoPath)
    return JSON.stringify([baseRef, headRef, mergeBase])
  }

  return {
    sidebar_projects: () => (projects.has(id) ? [snapshot()] : []),
    project_snapshot: ({ path }) => {
      if (!path) throw new Error("Choose a Git repository.")
      worktreeAt(repo, path)
      return snapshot()
    },
    project_by_id: projectById,
    remove_sidebar_project: ({ project }) => {
      if (!project) throw new Error("Choose a project to remove.")
      projects.delete(project)
      return null
    },
    open_repository: openRepository,
    window_session: () => ({
      label: "main",
      active: active?.project === id ? active : null,
    }),
    save_window_project: (session) => {
      active = session.active ?? null
      return null
    },
    clear_window_project: ({ project }) => {
      if (active?.project === project) active = null
      return null
    },
    take_opened_repositories: () => [],
    list_directory: ({ path }) => {
      const directory = path || "/demo"
      const directories = new Set(["/", "/demo", ...repo.worktrees.keys()])
      for (const worktree of repo.worktrees.values()) {
        for (const file of worktree.files.keys()) {
          const parts = file.split("/").slice(0, -1)
          let parent = worktree.path
          for (const part of parts) {
            if (part.startsWith(".")) break
            parent += `/${part}`
            directories.add(parent)
          }
        }
      }
      if (!directories.has(directory))
        throw new Error(`Could not open ${directory}.`)
      const parentOf = (entry: string) =>
        entry.slice(0, entry.lastIndexOf("/")) || "/"
      return {
        path: directory,
        parent: directory === "/" ? null : parentOf(directory),
        isRepository: repo.worktrees.has(directory),
        entries: [...directories]
          .sort()
          .filter((entry) => entry !== "/" && parentOf(entry) === directory)
          .map((path) => ({
            path,
            name: path.split("/").at(-1)!,
            isRepository: repo.worktrees.has(path),
          })),
      } satisfies DirectoryListing
    },
    project_layout: ({ project, clientId }) => ({
      path: projectById({ project }).path,
      layout: layouts.get(clientId) ?? null,
    }),
    save_project_layout: ({ project, clientId, layout }) => {
      projectById({ project })
      layouts.set(clientId, layout)
      return null
    },
    settings: () => Object.fromEntries(settings),
    set_setting: ({ key, value }) => {
      settings.set(key, value)
      return null
    },
    viewed_files: (args) =>
      [...(comparisons.get(comparisonKey(args)) ?? [])]
        .sort(([a], [b]) =>
          a < b ? -1
          : a > b ? 1
          : 0,
        )
        .map(([path, identity]) => ({ path, identity }) satisfies ViewedFile),
    set_file_viewed: (args) => {
      const key = comparisonKey(args)
      const files = comparisons.get(key) ?? new Map<string, string>()
      if (args.viewed) {
        files.set(args.path, args.identity)
        comparisons.delete(key)
        comparisons.set(key, files)
        if (comparisons.size > 50)
          comparisons.delete(comparisons.keys().next().value!)
      } else {
        files.delete(args.path)
        if (files.size === 0) comparisons.delete(key)
      }
      return null
    },
    project_icon: () => null,
  } satisfies DemoHandlers
}

export const inertHandlers = {
  open_worktree: () => {
    throw new Error(
      "Opening worktrees in other apps isn't available in the browser demo.",
    )
  },
} satisfies DemoHandlers
