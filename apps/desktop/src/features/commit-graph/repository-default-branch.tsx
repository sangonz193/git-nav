import { showErrorToast } from "@/lib/error-toast"
import { invoke } from "@/lib/ipc"
import { useMutation } from "@tanstack/react-query"
import {
  NativeSelect,
  NativeSelectOption,
} from "@workspace/shadcn/components/native-select"

import { refLabel } from "../diff/diff-title"
import { useRepositoryReferences } from "./use-repository-references"

export function RepositoryDefaultBranch({
  defaultBranch,
  override,
  onSaved,
  repoPath,
}: {
  defaultBranch: string | null
  override: string | null
  onSaved: () => Promise<void>
  repoPath: string
}) {
  const references = useRepositoryReferences(repoPath)
  const branches = references.data
    ?.filter((ref) => ref.kind !== "tag")
    .sort((left, right) => left.name.localeCompare(right.name))
  const save = useMutation({
    mutationFn: (reference: string | null) =>
      invoke("set_repository_default_branch", { repoPath, reference }),
    onSuccess: onSaved,
    onError: (error) =>
      showErrorToast("Could not save the default branch.", error),
  })
  return (
    <label className="grid gap-2 p-3 text-sm">
      Default branch
      <NativeSelect
        className="w-full"
        disabled={save.isPending}
        onChange={(event) => save.mutate(event.target.value || null)}
        value={override ?? ""}
      >
        <NativeSelectOption value="">
          {override === null && defaultBranch ?
            `Automatic (${refLabel(defaultBranch)})`
          : "Automatic"}
        </NativeSelectOption>
        {override && !branches?.some((ref) => ref.revision === override) && (
          <NativeSelectOption value={override}>
            {refLabel(override)}
          </NativeSelectOption>
        )}
        {branches?.map((ref) => (
          <NativeSelectOption key={ref.revision} value={ref.revision}>
            {ref.name}
            {ref.kind === "branch" ? " (local)" : ""}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {references.isError && (
        <span className="text-destructive">Could not load branches.</span>
      )}
    </label>
  )
}
