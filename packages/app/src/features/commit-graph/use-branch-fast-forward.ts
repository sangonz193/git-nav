import type { CompletedOperation } from "@workspace/ipc/generated/CompletedOperation"
import type { CleanupOptions } from "@workspace/ipc/generated/CleanupOptions"
import { useMutation, useQuery } from "@tanstack/react-query"
import { showErrorToast } from "@/lib/error-toast"
import { invoke } from "@/lib/ipc"
import { toast } from "sonner"
import { useEffect, useId, useState } from "react"

export function useBranchFastForward({
  cleanOptions,
  graphVersion,
  pullRequestVersion,
  onCompleted,
  repoPath,
  worktreeState,
}: {
  cleanOptions: CleanupOptions
  graphVersion: number
  pullRequestVersion: string | null
  onCompleted: (result: CompletedOperation) => void
  repoPath: string
  worktreeState: string | null
}) {
  const [isConfirmationOpen, setIsConfirmationOpen] = useState(false)
  const panel = useId()
  const fastForwardMutation = useMutation({
    mutationFn: (confirmed: { target: string; branches: string[] }) =>
      invoke("fast_forward_merged_branches", {
        repoPath,
        options: cleanOptions,
        ...confirmed,
      }),
    onSuccess: (result) => {
      setIsConfirmationOpen(false)
      if (result.failed.length) {
        toast(
          `Could not fast-forward ${result.failed.map(({ branch }) => branch).join(", ")}`,
          {
            description: result.failed
              .map(({ branch, message }) => `${branch}: ${message}`)
              .join("\n"),
          },
        )
      }
      if (!result.moved.length) {
        if (!result.failed.length) {
          toast("No branches were moved because the candidate list changed.")
        }
        return
      }
      onCompleted({
        summary: `Fast-forwarded ${result.moved.length} branch${result.moved.length === 1 ? "" : "es"} to ${result.target}.`,
        updates: result.updates,
      })
    },
    onError: (message) => {
      void refetch()
      showErrorToast("Could not fast-forward branches.", message)
    },
  })
  // Repository changes stay out of the key so a busy repository cannot keep restarting the read.
  const repositoryState = `${graphVersion}\0${pullRequestVersion}\0${worktreeState}`
  const [readState, setReadState] = useState<string | null>(null)
  const previewQuery = useQuery({
    queryKey: ["fastForwardCandidates", repoPath, panel, cleanOptions],
    queryFn: () => {
      setReadState(repositoryState)
      return invoke("preview_fast_forward_candidates", {
        repoPath,
        options: cleanOptions,
      })
    },
    refetchOnWindowFocus: false,
    retry: false,
  })
  const { fetchStatus, refetch } = previewQuery
  useEffect(() => {
    if (fetchStatus === "idle" && readState !== repositoryState) {
      void refetch()
    }
  }, [fetchStatus, readState, refetch, repositoryState])
  const preview = previewQuery.data?.candidates ?? null
  const movable = preview?.filter((candidate) => !candidate.blocker) ?? []
  const target = previewQuery.data?.target
  return {
    candidateCount: movable.length,
    fastForward: () => {
      if (target)
        fastForwardMutation.mutate({
          target,
          branches: movable.map(({ branch }) => branch),
        })
    },
    isConfirmationOpen,
    isPending: fastForwardMutation.isPending,
    // A read still owed to a change keeps the badge loading, so it does not flash idle between reads.
    isPreviewPending: fetchStatus !== "idle" || readState !== repositoryState,
    preview,
    previewError: previewQuery.error && String(previewQuery.error),
    setIsConfirmationOpen,
    target,
  }
}
