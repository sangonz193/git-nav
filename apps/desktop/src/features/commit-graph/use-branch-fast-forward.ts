import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { showErrorToast } from "@/lib/error-toast"
import { invoke } from "@/lib/ipc"
import { loadSettings, saveSetting } from "@/lib/settings"
import { toast } from "sonner"
import { useEffect, useEffectEvent, useId, useState } from "react"

import type { CompletedOperation } from "./commit-operations"
import type { CleanOptions } from "./commit-graph-view"

export type FastForwardCandidate = {
  branch: string
  worktree: string | null
  blocker: string | null
}
type BranchFastForward = {
  target: string
  moved: string[]
  failed: { branch: string; message: string }[]
  updates: CompletedOperation["updates"]
}

class PreviewError extends Error {
  readonly repositoryState: string

  constructor(repositoryState: string, cause: unknown) {
    super(String(cause), { cause })
    this.repositoryState = repositoryState
  }
}

export function useBranchFastForward({
  cleanOptions,
  graphVersion,
  projectId,
  pullRequestVersion,
  onCompleted,
  repoPath,
  worktreeState,
}: {
  cleanOptions: CleanOptions
  graphVersion: number
  projectId: string | undefined
  pullRequestVersion: number
  onCompleted: (result: CompletedOperation) => void
  repoPath: string
  worktreeState: string | null
}) {
  const [isConfirmationOpen, setIsConfirmationOpen] = useState(false)
  const panelId = useId()
  const queryClient = useQueryClient()
  const key = `graph.fastForwardTarget:${projectId}`
  const queryKey = ["setting", key]
  const settings = useQuery({
    enabled: Boolean(projectId),
    queryKey,
    queryFn: async () => {
      const value = (await loadSettings())[key]
      return typeof value === "string" ? value : null
    },
    retry: false,
  })
  const saveTarget = useMutation({
    scope: { id: key },
    mutationFn: (target: string | null) => saveSetting(key, target),
    onSuccess: async (_, target) => {
      await queryClient.cancelQueries({ queryKey })
      queryClient.setQueryData(queryKey, target)
    },
    onError: (error) =>
      showErrorToast("Could not save the fast-forward target.", error),
  })
  const target = settings.data ?? null
  const settingsError = settings.fetchStatus === "idle" ? settings.error : null
  const ready =
    settings.isSuccess &&
    !saveTarget.isPending &&
    (!isConfirmationOpen || settings.fetchStatus === "idle")
  const refreshTarget = (cancelRefetch = true) => {
    if (projectId && !saveTarget.isPending) {
      void settings.refetch({ cancelRefetch })
    }
  }
  // Query focus refetching only listens for visibilitychange, which does not fire when switching between visible windows.
  const refreshTargetOnFocus = useEffectEvent(() => refreshTarget(false))
  useEffect(() => {
    const onFocus = () => refreshTargetOnFocus()
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [])
  const fastForwardMutation = useMutation({
    mutationFn: (confirmed: { target: string | null; branches: string[] }) =>
      invoke<BranchFastForward>("fast_forward_merged_branches", {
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
    onError: (message) =>
      showErrorToast("Could not fast-forward branches.", message),
  })
  // Repository changes stay out of the key so a busy repository cannot keep restarting the read.
  const repositoryState = `${graphVersion}\0${pullRequestVersion}\0${worktreeState}`
  const previewQuery = useQuery({
    enabled: ready,
    queryKey: [
      "fastForwardCandidates",
      panelId,
      repoPath,
      cleanOptions,
      target,
    ],
    queryFn: async () => {
      try {
        const candidates = await invoke<FastForwardCandidate[]>(
          "preview_fast_forward_candidates",
          { repoPath, options: cleanOptions, target },
        )
        return { repositoryState, candidates }
      } catch (error) {
        throw new PreviewError(repositoryState, error)
      }
    },
    refetchOnWindowFocus: false,
    retry: false,
  })
  const { data, error, fetchStatus, refetch } = previewQuery
  const attemptedState =
    error instanceof PreviewError ?
      error.repositoryState
    : data?.repositoryState
  const stale =
    attemptedState !== undefined && attemptedState !== repositoryState
  useEffect(() => {
    if (ready && stale && fetchStatus === "idle") {
      void refetch({ cancelRefetch: false })
    }
  }, [attemptedState, fetchStatus, ready, refetch, stale])
  const preview = ready ? (data?.candidates ?? null) : null
  const movable = preview?.filter((candidate) => !candidate.blocker) ?? []
  return {
    candidateCount: movable.length,
    fastForward: () =>
      fastForwardMutation.mutate({
        target,
        branches: movable.map((candidate) => candidate.branch),
      }),
    isConfirmationOpen,
    isPending: fastForwardMutation.isPending,
    isPreviewPending: ready ? fetchStatus !== "idle" || stale : !settingsError,
    preview,
    previewError:
      settingsError ? "Could not load the repository’s fast-forward setting."
      : ready && error ? error.message
      : null,
    refreshTarget,
    setIsConfirmationOpen: (open: boolean) => {
      if (open) refreshTarget()
      setIsConfirmationOpen(open)
    },
    setTarget: saveTarget.mutate,
    settingsReady: ready,
    target,
  }
}
