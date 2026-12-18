import type { CompletedOperation } from "@workspace/ipc/generated/CompletedOperation"
import { useMutation } from "@tanstack/react-query"
import { showErrorToast } from "@/lib/error-toast"
import { invoke } from "@/lib/ipc"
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
import { Input } from "@workspace/shadcn/components/input"
import {
  RadioGroup,
  RadioGroupItem,
} from "@workspace/shadcn/components/radio-group"
import { cn } from "@workspace/shadcn/lib/utils"
import { TriangleAlert } from "lucide-react"
import { useEffect, useEffectEvent, useMemo, useState } from "react"

import { splitRefLabel } from "./commit-graph"
import {
  branchOperationById,
  CHIP_ICONS,
  flag,
  operationById,
  operationTitle,
  predictConflicts,
  resolveFields,
  type DialogRequest,
  type Label,
  type NameKind,
  type Operation,
  type OperationRequest,
  type OperationState,
  type Plan,
  type Values,
} from "./commit-operations"

const PREDICTION_DEBOUNCE = 200

// A ref name is told apart by its tail, so the tail stays put and the middle gives way. A name with a kind
// carries its icon the way the graph chips do, so the two read as one thing inside a sentence.
export function RefName({ kind, name }: { kind?: NameKind; name: string }) {
  const { start, end } =
    kind === "worktree" || kind === "stash" ?
      { start: name, end: "" }
    : splitRefLabel(name)
  const Icon = kind && CHIP_ICONS[kind]
  return (
    <span
      className={cn(
        "flex min-w-0 items-center",
        Icon && "[&_svg]:size-3.5! [&_svg]:text-muted-foreground",
      )}
    >
      {Icon && <Icon className="mr-1" />}
      <span className="min-w-0 truncate whitespace-pre">{start}</span>
      {end && <span className="shrink-0 whitespace-pre">{end}</span>}
    </span>
  )
}

export function LabelText({ label }: { label: Label }) {
  if (typeof label === "string") {
    return <span className="max-w-80 min-w-0 truncate">{label}</span>
  }
  return (
    <span className="flex max-w-80 min-w-0">
      {label.before && (
        <span className="shrink-0 whitespace-pre">{label.before}</span>
      )}
      <RefName kind={label.kind} name={label.name} />
      {label.after && (
        <span className="shrink-0 whitespace-pre">{label.after}</span>
      )}
    </span>
  )
}

type OperationDialogProps = {
  onClose: () => void
  onCompleted: (completed: CompletedOperation) => void
  repoPath: string
  request: DialogRequest
}

export function OperationDialog({ request, ...props }: OperationDialogProps) {
  return "into" in request ?
      <OperationForm
        {...props}
        operation={branchOperationById(request.id)}
        request={request}
      />
    : <OperationForm
        {...props}
        operation={operationById(request.id)}
        request={request}
      />
}

function OperationForm<Request extends OperationRequest>({
  onClose,
  onCompleted,
  operation,
  repoPath,
  request,
}: Omit<OperationDialogProps, "request"> & {
  operation: Operation<Request>
  request: Request
}) {
  const fail = (reason: unknown) => {
    showErrorToast(`${operationTitle(operation, request)} failed`, reason)
    onClose()
  }
  const failLookup = useEffectEvent(fail)
  const [entered, setEntered] = useState<Values>({})
  const [state, setState] = useState<OperationState>({
    branch: null,
    mergeBase: null,
    prediction: null,
  })
  const { fields, values } = useMemo(
    () => resolveFields(operation, request, entered),
    [operation, request, entered],
  )
  const firstTextField = fields.find((field) => field.kind === "text")?.key
  const needs = useMemo(
    () => operation.needs?.(request, values, state.branch?.sha) ?? {},
    [operation, request, values, state.branch?.sha],
  )
  const blocks = operation.blocks(request, state, values)
  const warnings = operation.warnings(request, state, values)
  const plan =
    blocks.length === 0 ? operation.plan(request, values, state) : null
  const { isPending, mutate } = useMutation({
    mutationFn: (plan: Plan) =>
      invoke(plan.command, { repoPath, ...plan.args }),
    onSuccess: (result) => {
      if (result.outcome === "failed") {
        fail(
          result.files.length > 0 ?
            `Conflicts in:\n${result.files.join("\n")}`
          : result.message,
        )
        return
      }
      onCompleted(result)
    },
    onError: fail,
  })

  useEffect(() => {
    if (!needs.branch) {
      return
    }
    let disposed = false
    invoke("branch_operation_state", {
      repoPath,
      branch: needs.branch,
    })
      .then(
        (branch) =>
          !disposed && setState((current) => ({ ...current, branch })),
      )
      .catch((message: unknown) => !disposed && failLookup(message))
    return () => {
      disposed = true
    }
  }, [needs.branch, repoPath])

  useEffect(() => {
    const [left, right] = needs.mergeBase ?? []
    if (!left || !right) {
      return
    }
    let disposed = false
    invoke("merge_base", { repoPath, left, right })
      .then(
        (mergeBase) =>
          !disposed && setState((current) => ({ ...current, mergeBase })),
      )
      .catch((message: unknown) => !disposed && failLookup(message))
    return () => {
      disposed = true
    }
  }, [needs.mergeBase, repoPath])

  useEffect(() => {
    const { prediction } = needs
    if (!prediction) {
      return
    }
    let disposed = false
    const timeout = window.setTimeout(() => {
      predictConflicts(repoPath, prediction)
        .then(
          (prediction) =>
            !disposed && setState((current) => ({ ...current, prediction })),
        )
        .catch(() => undefined)
    }, PREDICTION_DEBOUNCE)
    return () => {
      disposed = true
      window.clearTimeout(timeout)
    }
  }, [needs, repoPath])

  const waiting =
    (Boolean(needs.branch) && !state.branch) ||
    (Boolean(needs.prediction) && state.prediction === null) ||
    (Boolean(needs.mergeBase) && state.mergeBase === null)

  return (
    <AlertDialog onOpenChange={(open) => !open && onClose()} open>
      {/* A phone keyboard would cover a centered dialog's lower half, actions included. */}
      <AlertDialogContent className="max-md:top-[calc(var(--titlebar-height)+1rem)] max-md:max-h-[calc(100%-var(--titlebar-height)-2rem)] max-md:translate-y-0">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {operationTitle(operation, request)}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {operation.description(request, values)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {fields.length > 0 && (
          <div className="grid gap-3 text-sm">
            {fields.map((field) =>
              field.kind === "text" ?
                <label className="grid gap-1" key={field.key}>
                  <span className="text-muted-foreground">{field.label}</span>
                  <Input
                    autoFocus={field.key === firstTextField}
                    onChange={(event) =>
                      setEntered((current) => ({
                        ...current,
                        [field.key]: event.target.value,
                      }))
                    }
                    placeholder={field.placeholder}
                    value={values[field.key] ?? ""}
                  />
                </label>
              : field.kind === "toggle" ?
                <label className="flex items-start gap-2" key={field.key}>
                  <Checkbox
                    checked={flag(values, field.key)}
                    className="mt-0.5"
                    onCheckedChange={(checked) =>
                      setEntered((current) => ({
                        ...current,
                        [field.key]: String(checked === true),
                      }))
                    }
                  />
                  <span>{field.label}</span>
                </label>
              : <fieldset className="grid gap-2" key={field.key}>
                  <legend className="text-muted-foreground">
                    {field.label}
                  </legend>
                  <RadioGroup
                    onValueChange={(choice) =>
                      setEntered((current) => ({
                        ...current,
                        [field.key]: choice,
                      }))
                    }
                    value={values[field.key] ?? ""}
                  >
                    {field.choices.map((choice) => (
                      <label
                        className="flex items-start gap-2"
                        key={choice.value}
                      >
                        <RadioGroupItem
                          className="mt-0.5"
                          value={choice.value}
                        />
                        <span className="min-w-0">
                          <span className="block">{choice.label}</span>
                          {choice.description && (
                            <span className="block text-xs text-muted-foreground">
                              {choice.description}
                            </span>
                          )}
                        </span>
                      </label>
                    ))}
                  </RadioGroup>
                </fieldset>,
            )}
          </div>
        )}
        {blocks.length > 0 && (
          <p className="text-sm text-muted-foreground">{`Unavailable: ${blocks.map((block) => block.reason).join(", ")}.`}</p>
        )}
        {warnings.length > 0 && (
          <ul className="grid gap-2 text-sm">
            {warnings.map((warning) => (
              <li className="flex items-start gap-2" key={warning.message}>
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-400" />
                <div className="min-w-0">
                  <p>{warning.message}</p>
                  {warning.files && (
                    <ul className="font-mono text-xs text-muted-foreground">
                      {warning.files.map((file) => (
                        <li key={file}>{file}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {plan && (
          <code className="overflow-x-auto rounded-lg border p-3 font-mono text-xs whitespace-pre">
            {plan.argv.join(" ")}
          </code>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>Cancel</AlertDialogCancel>
          <Button
            disabled={isPending || !plan || waiting}
            onClick={() => plan && mutate(plan)}
            type="button"
            variant={operation.destructive ? "destructive" : "default"}
          >
            {isPending ?
              "Working…"
            : waiting ?
              "Checking…"
            : operation.action(request, values)}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
