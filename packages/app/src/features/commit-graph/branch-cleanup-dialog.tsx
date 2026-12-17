import type { CleanupOptions } from "@workspace/ipc/generated/CleanupOptions"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@workspace/shadcn/components/alert-dialog"
import { Button } from "@workspace/shadcn/components/button"
import { Checkbox } from "@workspace/shadcn/components/checkbox"

import type { ViewConfigChange } from "./commit-graph-view"
import { cleanupSections } from "./cleanup-sections"
import type { useBranchCleanup } from "./use-branch-cleanup"

export function BranchCleanupDialog({
  cleanOptions,
  cleanup,
  updateConfig,
}: {
  cleanOptions: CleanupOptions
  cleanup: ReturnType<typeof useBranchCleanup>
  updateConfig: (change: ViewConfigChange) => void
}) {
  const { preview, previewError } = cleanup
  return (
    <AlertDialog
      onOpenChange={cleanup.setIsConfirmationOpen}
      open={cleanup.isConfirmationOpen}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Clean merged branches?</AlertDialogTitle>
          <AlertDialogDescription>
            {cleanOptions.includeRemoteBranches ?
              "Selected branches will be permanently deleted. Remote branches are deleted on their remote."
            : "Selected local branches will be permanently deleted."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="grid gap-3 text-sm">
          <label className="flex items-start gap-2">
            <Checkbox
              checked={cleanOptions.deleteMergedPullRequestBranches}
              className="mt-0.5"
              onCheckedChange={(checked) =>
                updateConfig({
                  cleanOptions: {
                    deleteMergedPullRequestBranches: checked === true,
                  },
                })
              }
            />
            <span>
              Delete branches whose tip matches the head of a merged pull
              request.
            </span>
          </label>
          <label className="flex items-start gap-2">
            <Checkbox
              checked={cleanOptions.deleteMergedBranches}
              className="mt-0.5"
              onCheckedChange={(checked) =>
                updateConfig({
                  cleanOptions: {
                    deleteMergedBranches: checked === true,
                  },
                })
              }
            />
            <span>
              Delete branches with no commits ahead of the default branch that
              are not checked out in a worktree that still exists.
            </span>
          </label>
          <label className="flex items-start gap-2">
            <Checkbox
              checked={cleanOptions.deleteSquashMergedBranches}
              className="mt-0.5"
              onCheckedChange={(checked) =>
                updateConfig({
                  cleanOptions: {
                    deleteSquashMergedBranches: checked === true,
                  },
                })
              }
            />
            <span>
              Delete branches whose changes already sit on the default branch as
              one squashed commit, matched by content rather than by a record of
              the merge.
            </span>
          </label>
          <label className="flex items-start gap-2">
            <Checkbox
              checked={cleanOptions.includeRemoteBranches}
              className="mt-0.5"
              onCheckedChange={(checked) =>
                updateConfig({
                  cleanOptions: {
                    includeRemoteBranches: checked === true,
                  },
                })
              }
            />
            <span>
              Also delete matching branches on their remotes. The default branch
              and remote branches tracked by worktree checkouts are kept.
            </span>
          </label>
        </div>
        <div className="max-h-52 overflow-y-auto rounded-lg border p-3 text-sm">
          {cleanup.isPreviewPending && (
            <p className="text-muted-foreground">Finding branches to clean…</p>
          )}
          {previewError && <p className="text-destructive">{previewError}</p>}
          {preview?.length === 0 && (
            <p className="text-muted-foreground">
              No branches match the selected cleanup options.
            </p>
          )}
          {preview && preview.length > 0 && (
            <div className="grid gap-3">
              {cleanupSections(preview).map(({ candidates, label, reason }) => (
                <section className="grid gap-1" key={reason}>
                  <h3 className="font-medium">{label}</h3>
                  <ul className="font-mono text-xs text-muted-foreground">
                    {candidates.map((candidate) => (
                      <li key={candidate.reference}>
                        <label className="flex items-start gap-2">
                          <Checkbox
                            checked={
                              !cleanup.excludedReferences.has(
                                candidate.reference,
                              )
                            }
                            className="mt-0.5 after:inset-0"
                            onCheckedChange={(checked) =>
                              cleanup.setCandidateChecked(
                                candidate.reference,
                                checked === true,
                              )
                            }
                          />
                          <span>
                            {candidate.branch}
                            {candidate.missingWorktrees.length > 0 && (
                              <span
                                className="font-sans"
                                title={candidate.missingWorktrees.join("\n")}
                              >
                                {" "}
                                · worktree folder missing
                              </span>
                            )}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={cleanup.isPending}>
            Cancel
          </AlertDialogCancel>
          <Button
            disabled={
              cleanup.isPending ||
              cleanup.selectedCount === 0 ||
              Boolean(previewError)
            }
            onClick={() => cleanup.clean()}
            type="button"
            variant="destructive"
          >
            {cleanup.isPending ? "Cleaning…" : "Clean branches"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
