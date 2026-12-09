import { invoke } from "@/lib/ipc"
import { queryOptions, useQuery } from "@tanstack/react-query"

import type { Reference } from "../diff/reference-search"

export function repositoryReferencesOptions(repoPath: string) {
  return queryOptions({
    queryFn: () => invoke<Reference[]>("repository_references", { repoPath }),
    queryKey: ["repository-references", repoPath],
    retry: false,
  })
}

export function useRepositoryReferences(repoPath: string) {
  return useQuery(repositoryReferencesOptions(repoPath))
}
