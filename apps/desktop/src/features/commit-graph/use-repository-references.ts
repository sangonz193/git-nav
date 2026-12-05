import { invoke } from "@/lib/ipc"
import { useQuery } from "@tanstack/react-query"

import type { Reference } from "../diff/reference-search"

export function useRepositoryReferences(repoPath: string, enabled = true) {
  return useQuery({
    enabled,
    queryFn: () => invoke<Reference[]>("repository_references", { repoPath }),
    queryKey: ["repository-references", repoPath],
    retry: false,
  })
}
