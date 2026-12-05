import { useQuery } from "@tanstack/react-query"
import { useState } from "react"

import { imageUrl, invoke } from "@/lib/ipc"
import type { Project } from "../repository/project"
import { projectHue, projectInitial } from "./project-monogram"

export function ProjectIcon({ project }: { project: Project }) {
  const icon = useQuery({
    queryFn: () =>
      invoke<string | null>("project_icon", { repoPath: project.path }),
    queryKey: [
      "project-icon",
      project.path,
      project.worktrees.find(({ path }) => path === project.path)?.head,
    ],
    retry: false,
  })
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const url = icon.data ? imageUrl(icon.data) : null

  if (url && url !== failedUrl) {
    return (
      <img
        alt=""
        className="size-4 shrink-0 rounded-sm object-contain"
        onError={() => setFailedUrl(url)}
        src={url}
      />
    )
  }

  return (
    <span
      aria-hidden
      className="flex size-4 shrink-0 items-center justify-center rounded-sm text-[10px] leading-none font-semibold text-white"
      style={{ backgroundColor: `oklch(0.55 0.12 ${projectHue(project.id)})` }}
    >
      {projectInitial(project.name)}
    </span>
  )
}
