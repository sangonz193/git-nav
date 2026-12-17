import { invoke } from "@/lib/ipc"
import { queryOptions, useQuery } from "@tanstack/react-query"

export function repositoryReferencesOptions(repoPath: string) {
  return queryOptions({
    queryFn: () => invoke("repository_references", { repoPath }),
    queryKey: ["repository-references", repoPath],
    retry: false,
  })
}

export function useRepositoryReferences(repoPath: string) {
  return useQuery(repositoryReferencesOptions(repoPath))
}
