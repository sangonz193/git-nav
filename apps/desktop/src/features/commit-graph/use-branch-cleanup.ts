import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query"
import { showErrorToast } from "@/lib/error-toast"
import { invoke } from "@/lib/ipc"
import { toast } from "sonner"
import { useEffect, useState } from "react"

import type { CleanOptions } from "./commit-graph-view"

type BranchCleanup = {
  candidates: string[]
  deleted: string[]
  failed: string[]
}
type CleanResult = { report: string } | { result: BranchCleanup }
export type CleanupCandidate = {
  branch: string
  missingWorktrees: string[]
  reasons: CleanupReason[]
  reference: string
}
export type CleanupReason =
  | "squashMergedPullRequest"
  | "mergedIntoDefaultBranch"
  | "squashedIntoDefaultBranch"

export function useBranchCleanup({
  cleanOptions,
  graphVersion,
  pullRequestVersion,
  refreshGraph,
  repoPath,
  worktreeState,
}: {
  cleanOptions: CleanOptions
  graphVersion: number
  pullRequestVersion: number
  refreshGraph: () => void
  repoPath: string
  worktreeState: string | null
}) {
  const [isConfirmationOpen, setConfirmationOpen] = useState(false)
  const [excludedReferences, setExcludedReferences] = useState(
    () => new Set<string>(),
  )
  function setIsConfirmationOpen(open: boolean) {
    setConfirmationOpen(open)
    if (!open) setExcludedReferences(new Set())
  }
  const cleanMutation = useMutation({
    mutationFn: async (references: string[]): Promise<CleanResult> => {
      if (
        !cleanOptions.deleteMergedPullRequestBranches &&
        !cleanOptions.deleteMergedBranches &&
        !cleanOptions.deleteSquashMergedBranches
      ) {
        return { report: "Select at least one cleanup option." }
      }
      return {
        result: await invoke<BranchCleanup>("delete_squashed_branches", {
          repoPath,
          options: cleanOptions,
          references,
        }),
      }
    },
    onSuccess: (outcome) => {
      setIsConfirmationOpen(false)
      if ("report" in outcome) {
        toast(outcome.report)
        return
      }
      const { result } = outcome
      const details = [
        result.deleted.length ?
          `Deleted ${result.deleted.length} merged PR branch${result.deleted.length === 1 ? "" : "es"}.`
        : null,
        result.failed.length ?
          `Could not delete: ${result.failed.join(", ")}`
        : null,
        !result.deleted.length && !result.failed.length ?
          "No branches were deleted because the candidate list changed."
        : null,
      ].filter(Boolean)
      const [title, ...description] = details
      toast(title, { description: description.join("\n") })
      refreshGraph()
    },
    onError: (message) => showErrorToast("Could not delete branches.", message),
  })
  // Repository changes stay out of the key so a busy repository cannot keep restarting the read.
  const repositoryState = `${graphVersion}\0${pullRequestVersion}\0${worktreeState}`
  const [readState, setReadState] = useState<string | null>(null)
  const previewQuery = useQuery({
    queryKey: ["cleanupCandidates", repoPath, cleanOptions],
    queryFn: () => {
      setReadState(repositoryState)
      return invoke<CleanupCandidate[]>("preview_cleanup_candidates", {
        repoPath,
        options: cleanOptions,
      })
    },
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false,
    retry: false,
  })
  const { fetchStatus, refetch } = previewQuery
  useEffect(() => {
    if (fetchStatus === "idle" && readState !== repositoryState) {
      void refetch()
    }
  }, [fetchStatus, readState, refetch, repositoryState])
  const cleanPreview = previewQuery.data ?? null
  const selectedReferences =
    cleanPreview
      ?.filter(({ reference }) => !excludedReferences.has(reference))
      .map(({ reference }) => reference) ?? []
  return {
    candidateCount: cleanPreview?.length ?? 0,
    clean: () => cleanMutation.mutate(selectedReferences),
    excludedReferences,
    isConfirmationOpen,
    isPending: cleanMutation.isPending,
    // A read still owed to a change keeps the badge loading, so it does not flash idle between reads.
    isPreviewPending: fetchStatus !== "idle" || readState !== repositoryState,
    preview: cleanPreview,
    previewError: previewQuery.error && String(previewQuery.error),
    selectedCount: selectedReferences.length,
    setCandidateChecked: (reference: string, checked: boolean) =>
      setExcludedReferences((previous) => {
        const next = new Set(previous)
        if (checked) next.delete(reference)
        else next.add(reference)
        return next
      }),
    setIsConfirmationOpen,
  }
}
