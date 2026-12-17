import type { Project } from "@workspace/ipc/generated/Project"
import { describe, expect, test } from "bun:test"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fileURLToPath } from "node:url"
import type { ComponentProps } from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { TooltipProvider } from "@workspace/shadcn/components/tooltip"
import { RepositorySidebar } from "./repository-sidebar"

function worktree(path: string, branch: string, isMain: boolean) {
  return {
    path,
    name: path.split("/").at(-1)!,
    branch,
    head: "",
    isMain,
    isDetached: false,
    isLocked: false,
    isPrunable: false,
  }
}

const projects: Project[] = [
  {
    id: "/code/app/.git",
    name: "app",
    path: "/code/app",
    worktrees: [
      worktree("/code/app", "main", true),
      worktree("/code/app-fix", "fix-branch", false),
    ],
  },
  {
    id: "/code/other/.git",
    name: "other",
    path: "/code/other",
    worktrees: [
      { ...worktree("/code/other", "trunk", true), isDetached: true },
    ],
  },
]

function Sidebar(props: Partial<ComponentProps<typeof RepositorySidebar>>) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <RepositorySidebar
          active={{ project: "/code/other/.git" }}
          onCollapse={() => {}}
          onOpenInNewWindow={() => {}}
          onRemove={() => {}}
          onSelect={() => {}}
          projects={projects}
          projectsError={null}
          {...props}
        />
      </TooltipProvider>
    </QueryClientProvider>
  )
}

describe("repository sidebar", () => {
  test("lists projects with the branch of their main folder and marks the one shown", () => {
    const markup = renderToStaticMarkup(<Sidebar />)

    expect(markup).toContain(">main<")
    expect(markup).toContain(">Detached<")
    expect(markup).not.toContain("fix-branch")
    expect(markup).not.toContain("/code/app-fix")
    expect(markup).not.toContain("Expand app")
    expect(markup.match(/aria-current="page"/g)).toHaveLength(1)
    expect(markup).toMatch(/aria-current="page"[^>]*title="\/code\/other"/)
  })

  test("filters projects as the user types", async () => {
    const child = Bun.spawn(
      [
        process.execPath,
        fileURLToPath(
          new URL(
            "./test-fixtures/repository-sidebar-filter.tsx",
            import.meta.url,
          ),
        ),
      ],
      {
        cwd: fileURLToPath(new URL("../../../../", import.meta.url)),
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    expect({ code, stdout, stderr }).toEqual({
      code: 0,
      stdout: "",
      stderr: "",
    })
  })
})
