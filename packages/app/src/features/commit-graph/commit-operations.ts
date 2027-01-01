import type { RefKind } from "@workspace/ipc/generated/RefKind"
import type { StashEntry } from "@workspace/ipc/generated/StashEntry"
import type { OperationResult } from "@workspace/ipc/generated/OperationResult"
import type { RepositoryState } from "@workspace/ipc/generated/RepositoryState"
import type { BranchOperability } from "@workspace/ipc/generated/BranchOperability"
import type { ConflictPrediction } from "@workspace/ipc/generated/ConflictPrediction"
import type {
  Command,
  CommandArgs,
  CommandResult,
} from "@workspace/ipc/commands"
import { invoke } from "@/lib/ipc"
import {
  AppWindow,
  Archive,
  ArrowDownToLine,
  ArrowUpFromLine,
  Cloud,
  CloudAlert,
  CloudCheck,
  CloudOff,
  Copy,
  GitBranch,
  GitCommitHorizontal,
  GitGraph,
  GitMerge,
  LogIn,
  Pencil,
  Scissors,
  Tag,
  Trash2,
  Undo2,
} from "lucide-react"
import type { ComponentType, ReactNode } from "react"

import {
  PENDING_OPERATION_LABELS,
  REF_LABELS,
  refName,
  refRevision,
  remoteBranchName,
  type Commit,
  type CommitSelection,
  type RefSelection,
  type Selection,
} from "./commit-graph"

export type Block = { reason: string }
export type Warning = { files?: string[]; message: string }

export type Operand =
  Selection | { entry: StashEntry; kind: "stash" } | { kind: "worktree" }
export type IntoBranch = { branch: string; worktreePath: string | null }
export type OperationRequest = {
  id: string
  repository: RepositoryState
  source: Selection | null
  target: Operand
}
type PickedBranchRequest = OperationRequest & { into: IntoBranch }
export type DialogRequest = OperationRequest | PickedBranchRequest
export type Field =
  | {
      choices: { description?: string; label: string; value: string }[]
      key: string
      kind: "choice"
      label: string
    }
  | {
      initial?: string
      key: string
      kind: "text"
      label: string
      placeholder?: string
    }
  | { initial?: boolean; key: string; kind: "toggle"; label: string }
export type Values = Record<string, string>
export type OperationState = {
  branch: BranchOperability | null
  mergeBase: string | null
  prediction: ConflictPrediction | null
}
type Needs = {
  branch?: string
  mergeBase?: [string, string]
  prediction?: PredictionRequest
}
export type PredictionRequest =
  | { branch: string; kind: "rebase"; onto: string; upstream: string }
  | { base: string; kind: "cherryPick" | "revert"; onto: string; tip: string }
  | { into: string; kind: "merge"; source: string }
export type Plan = {
  [C in Command]: CommandResult<C> extends OperationResult ?
    { argv: string[]; args: Omit<CommandArgs<C>, "repoPath">; command: C }
  : never
}[Command]
// A menu names what it acts on once, in its header, so the operations on it read as verbs and group by what
// they do to the repository. The selection group names the graph selection the same way, so its operations
// read as verbs too.
export const OPERATION_GROUPS = [
  "navigate",
  "sync",
  "selection",
  "integrate",
  "refs",
  "danger",
] as const
export type OperationGroup = (typeof OPERATION_GROUPS)[number]
// A ref name is the part of a label that can run long, so it is kept apart for the menu to shorten on its own.
// A worktree name looks just like a branch name, so the kind marks the name the way the chips already do.
export type NameKind = RefKind | "commit" | "stash" | "worktree"
export const CHIP_ICONS = {
  branch: GitBranch,
  commit: GitCommitHorizontal,
  remote: Cloud,
  stash: Archive,
  tag: Tag,
  worktree: AppWindow,
}
export const REMOTE_STATE_ICONS = {
  pushed: Cloud,
  synced: CloudCheck,
  unpushed: CloudOff,
  gone: CloudAlert,
}
export type Label =
  string | { after?: string; before?: string; kind?: NameKind; name: string }
export type Operation<Request extends OperationRequest = OperationRequest> = {
  action: (request: Request, values: Values) => string
  applicable: (request: OperationRequest) => boolean
  blocks: (request: Request, state: OperationState, values: Values) => Block[]
  description: (request: Request, values: Values) => string
  destructive?: boolean
  // A field can depend on what another field is set to, so an outcome that needs more input can ask for it.
  fields?: (request: Request, values: Values) => Field[]
  group: OperationGroup
  icon: ComponentType
  id: string
  label: (request: OperationRequest) => Label
  needs?: (request: Request, values: Values, branchSha?: string | null) => Needs
  plan: (request: Request, values: Values, state: OperationState) => Plan
  // A label that leans on the menu around it ("Merge into this branch") needs a title that stands alone in a dialog.
  title?: (request: Request) => string
  // The menu shows this reason under the label when the ref alone rules out the operation.
  unavailable?: (request: OperationRequest) => Label | null
  // Required, so every operation has to answer where it leaves the repository rather than let the user find out.
  warnings: (
    request: Request,
    state: OperationState,
    values: Values,
  ) => Warning[]
}

type BranchOperation = Operation<PickedBranchRequest> & { picksBranch: true }

export function labelText(label: Label) {
  return typeof label === "string" ? label : (
      `${label.before ?? ""}${label.name}${label.after ?? ""}`
    )
}

export function operationTitle<Request extends OperationRequest>(
  operation: Operation<Request>,
  request: Request,
) {
  return operation.title?.(request) ?? labelText(operation.label(request))
}

// The selection is what the selection group acts with, so the group names it once and its items only say where.
export function selectionLabel(source: Selection): Label {
  if (source.kind !== "commits") {
    return { kind: source.kind, name: refName(source.ref) }
  }
  const branch = source.branches[0]?.branch
  return branch ?
      { before: `${operandName(source)} on `, kind: "branch", name: branch }
    : operandName(source)
}
export type RefMenuComponents = {
  Item: ComponentType<{
    children: ReactNode
    className?: string
    disabled?: boolean
    onSelect?: () => void
    title?: string
  }>
  Label: ComponentType<{ children: ReactNode }>
  Separator: ComponentType
  Sub: ComponentType<{ children: ReactNode }>
  SubContent: ComponentType<{ children: ReactNode }>
  SubTrigger: ComponentType<{
    "aria-describedby"?: string
    "aria-label"?: string
    children: ReactNode
    textValue?: string
  }>
}

function isRef(operand: Operand): operand is RefSelection {
  return (
    operand.kind === "branch" ||
    operand.kind === "remote" ||
    operand.kind === "tag"
  )
}

function isCommits(operand: Operand): operand is CommitSelection {
  return operand.kind === "commits"
}

function isSingleCommit(operand: Operand) {
  return isCommits(operand) && operand.commits.length === 1
}

function intoBranch({ into }: PickedBranchRequest) {
  return into.branch
}

function isTrackable(operand: Operand) {
  return operand.kind === "remote" && operand.ref.remote !== null
}

export function operandName(operand: Operand) {
  if (isRef(operand)) {
    return refName(operand.ref)
  }
  if (operand.kind === "stash") {
    return operand.entry.name
  }
  if (operand.kind === "worktree") {
    return "the working tree"
  }
  return operand.commits.length === 1 ?
      operand.tip.hash.slice(0, 8)
    : `${operand.commits.length} commits`
}

// Every operand that git can name resolves to something it accepts on a command line.
function operandRef(operand: Operand) {
  if (isRef(operand)) {
    return refRevision(operand.ref)
  }
  if (operand.kind === "stash") {
    return operand.entry.name
  }
  return operand.kind === "commits" ? operand.tip.hash : ""
}

function operandSha(operand: Operand) {
  if (isRef(operand)) {
    return operand.sha
  }
  if (operand.kind === "stash") {
    return operand.entry.sha
  }
  return operand.kind === "commits" ? operand.tip.hash : ""
}

function commitCount(commits: Commit[]) {
  return `${commits.length} commit${commits.length === 1 ? "" : "s"}`
}

function sameOperand(left: Operand | null, right: Operand) {
  return (
    left !== null &&
    left.kind === right.kind &&
    operandName(left) === operandName(right) &&
    operandSha(left) === operandSha(right)
  )
}

export function flag(values: Values, key: string) {
  return values[key] === "true"
}

function worktreeBlocks(state: OperationState, name: string) {
  const blocks: Block[] = []
  if (state.branch?.pendingOperation) {
    blocks.push({
      reason: `${name} is ${PENDING_OPERATION_LABELS[state.branch.pendingOperation]}`,
    })
  }
  if (state.branch?.isDirty) {
    blocks.push({ reason: `${name} has uncommitted changes` })
  }
  return blocks
}

// A prediction names the commit that stops the operation, so the caller names what it was doing to that
// commit and where the stop leaves the repository.
function predictionWarnings(
  state: OperationState,
  verb: string,
  landing: string,
): Warning[] {
  if (state.prediction?.outcome === "conflicts") {
    return [
      {
        files: state.prediction.files,
        message: `${verb} ${state.prediction.commit.slice(0, 8)} “${state.prediction.subject}” is predicted to conflict in:`,
      },
      { message: landing },
    ]
  }
  return unpredictableWarnings(state)
}

function unpredictableWarnings(state: OperationState) {
  return state.prediction?.outcome === "unknown" ?
      [
        {
          message: `Conflicts could not be predicted: ${state.prediction.reason}`,
        },
      ]
    : []
}

// Cherry-pick and revert abort on a conflict or on a commit that changes nothing, so either outcome means the
// branch cannot take the operation.
export function predictsFailure(operationId: string) {
  return operationId === "cherryPick" || operationId === "revert"
}

export function predictedFailure(
  operationId: string,
  target: Operand,
  branch: string,
  prediction: ConflictPrediction | undefined,
) {
  if (prediction?.outcome === "empty") {
    const changes =
      target.kind === "commits" && target.commits.length > 1 ?
        "one of these changes"
      : "this change"
    return operationId === "revert" ?
        `${branch} doesn't have ${changes}`
      : `${branch} already has ${changes}`
  }
  if (prediction?.outcome === "conflicts") {
    return prediction.files.length === 1 ?
        `conflicts in ${prediction.files[0]}`
      : `conflicts in ${prediction.files.length} files`
  }
  return null
}

function predictedFailureBlocks(
  request: PickedBranchRequest,
  state: OperationState,
) {
  const reason = predictedFailure(
    request.id,
    request.target,
    intoBranch(request),
    state.prediction ?? undefined,
  )
  return reason ? [{ reason }] : []
}

// The reason a branch is unavailable is short enough to sit under it in the picker, so the dialog names the
// commit the operation would stop on.
function predictedStopWarnings(
  request: PickedBranchRequest,
  state: OperationState,
  verb: string,
) {
  const prediction = state.prediction
  if (prediction?.outcome === "conflicts") {
    return [
      {
        files: prediction.files,
        message: `${verb} ${prediction.commit.slice(0, 8)} “${prediction.subject}” is predicted to conflict in:`,
      },
    ]
  }
  if (prediction?.outcome === "empty") {
    return [
      {
        message: `${verb} ${prediction.commit.slice(0, 8)} “${prediction.subject}” is predicted to change nothing on ${intoBranch(request)}.`,
      },
    ]
  }
  return unpredictableWarnings(state)
}

export function containsMerge(target: Operand) {
  return (
    target.kind === "commits" &&
    target.commits.some((commit) => commit.parents.length > 1)
  )
}

// A local branch is the only thing a rebase can move, and only a branch at the tip carries the whole selection with it.
function rebaseSource(request: OperationRequest, values?: Values) {
  const { source } = request
  if (source?.kind === "branch") {
    return { base: null, branch: refName(source.ref), commits: null }
  }
  if (source?.kind === "commits" && source.branches.length > 0) {
    const branch =
      source.branches.find(
        (candidate) => candidate.branch === values?.branch,
      ) ?? source.branches[0]
    return { base: source.base, branch: branch.branch, commits: source.commits }
  }
  return null
}

function branchChoiceField(branches: { branch: string }[]): Field[] {
  return branches.length > 1 ?
      [
        {
          key: "branch",
          kind: "choice",
          label: "Branch to move",
          choices: branches.map(({ branch }) => ({
            value: branch,
            label: branch,
          })),
        },
      ]
    : []
}

const checkout: Operation = {
  id: "checkout",
  icon: LogIn,
  group: "navigate",
  applicable: ({ target }) =>
    (isRef(target) && !target.ref.checkedOut) ||
    (isCommits(target) && target.commits.length === 1),
  label: ({ target }) =>
    target.kind === "branch" ? "Check out"
    : target.kind === "remote" ? "Check out as a local branch"
    : "Check out (detached)",
  unavailable: ({ target }) =>
    isRef(target) && target.ref.worktrees.length > 0 ?
      {
        before: "Checked out in ",
        kind: "worktree",
        name: target.ref.worktrees[0].name,
      }
    : null,
  description: ({ repository, target }) =>
    repository.isDirty ?
      `This moves the working tree to ${operandName(target)}, and the uncommitted changes have to go somewhere.`
    : `This moves the working tree to ${operandName(target)}.`,
  fields: ({ repository, target }) => [
    ...(target.kind === "remote" ?
      [
        {
          initial: operandName(target).split("/").slice(1).join("/"),
          key: "name",
          kind: "text" as const,
          label: "Local branch name",
        },
      ]
    : []),
    ...(repository.isDirty ?
      [
        {
          key: "changes",
          kind: "choice" as const,
          label: "Uncommitted changes",
          choices: [
            {
              value: "stash",
              label: "Set aside and restore after",
              description:
                "Stashes the changes, checks out, then reapplies them.",
            },
            {
              value: "carry",
              label: "Carry across",
              description:
                "Leaves the changes in the working tree. Git refuses when a changed file differs between the two commits.",
            },
          ],
        },
      ]
    : []),
  ],
  blocks: ({ repository, target }, _state, values) => [
    ...(repository.pendingOperation ?
      [
        {
          reason: `this worktree is ${PENDING_OPERATION_LABELS[repository.pendingOperation]}`,
        },
      ]
    : []),
    ...(target.kind === "remote" && !values.name?.trim() ?
      [{ reason: "name the local branch" }]
    : []),
  ],
  warnings: ({ repository, target }, _state, values) => [
    ...(target.kind === "branch" || target.kind === "remote" ?
      []
    : [
        {
          message: `A detached HEAD is not on a branch, so commits made from ${operandName(target)} belong to no branch until you create one.`,
        },
      ]),
    ...(repository.isDirty && values.changes === "carry" ?
      [
        {
          message: `Git refuses to carry the changes across when a file you edited differs between here and ${operandName(target)}, and nothing moves when it does.`,
        },
      ]
    : []),
    ...(repository.isDirty && values.changes === "stash" ?
      [
        {
          message:
            "Changes that do not reapply cleanly stay in the stash and leave the files with conflict markers to resolve.",
        },
      ]
    : []),
  ],
  action: () => "Check out",
  plan: ({ target }, values) => {
    const reference =
      target.kind === "branch" ? operandName(target) : operandRef(target)
    const create = target.kind === "remote" ? values.name.trim() : null
    const track =
      Boolean(create) && target.kind === "remote" && target.ref.remote !== null
    const detach = target.kind === "tag" || isCommits(target)
    const stash = values.changes === "stash"
    return {
      argv: [
        "git",
        "switch",
        ...(detach ? ["--detach"]
        : create ? ["-c", create, ...(track ? ["--track"] : [])]
        : []),
        reference,
      ],
      command: "checkout_ref",
      args: {
        reference,
        options: { create, track, detach, stash },
      },
    }
  },
}

const push: Operation = {
  id: "push",
  icon: ArrowUpFromLine,
  group: "sync",
  applicable: ({ repository, target }) =>
    Boolean(repository.remote) && target.kind === "branch",
  label: ({ target }) => {
    const sync = isRef(target) ? target.ref.sync : null
    if (!sync?.upstream || sync.isGone) {
      return "Publish"
    }
    return sync.ahead > 0 ?
        {
          before: `Push ${sync.ahead} commit${sync.ahead === 1 ? "" : "s"} to `,
          name: sync.upstream,
        }
      : "Push"
  },
  unavailable: ({ target }) => {
    const sync = isRef(target) ? target.ref.sync : null
    return (
        sync?.upstream && !sync.isGone && sync.ahead === 0 && sync.behind === 0
      ) ?
        "Nothing to push"
      : null
  },
  description: ({ repository, target }) =>
    `This sends ${operandName(target)} to ${repository.remote}.`,
  fields: ({ target }) => {
    const sync = isRef(target) ? target.ref.sync : null
    return sync?.upstream && !sync.isGone && sync.behind > 0 ?
        [
          {
            key: "mode",
            kind: "choice" as const,
            label: "Remote is ahead",
            choices: [
              {
                value: "push",
                label: "Push",
                description: `Git rejects this while ${sync.upstream} has commits you do not have.`,
              },
              {
                value: "force",
                label: "Force push with lease",
                description: `Replaces ${sync.upstream} with your history, dropping its ${sync.behind} commit${sync.behind === 1 ? "" : "s"}. Refuses to run if the remote moved again.`,
              },
            ],
          },
        ]
      : []
  },
  blocks: ({ target }, _state, values) => {
    const sync = isRef(target) ? target.ref.sync : null
    return (
        sync?.upstream &&
          !sync.isGone &&
          sync.ahead === 0 &&
          sync.behind === 0 &&
          values.mode !== "force"
      ) ?
        [{ reason: `${sync.upstream} already has these commits` }]
      : []
  },
  warnings: ({ target }, _state, values) => {
    const sync = isRef(target) ? target.ref.sync : null
    if (!sync?.upstream || sync.isGone || sync.behind === 0) {
      return []
    }
    return values.mode === "force" ?
        [
          {
            message: `Force pushing rewrites ${sync.upstream} for everyone who has it, and drops its ${sync.behind} commit${sync.behind === 1 ? "" : "s"}.`,
          },
        ]
      : [
          {
            message: `${sync.upstream} has ${sync.behind} commit${sync.behind === 1 ? "" : "s"} you do not have, so the remote rejects this push and nothing is sent.`,
          },
        ]
  },
  action: () => "Push",
  plan: ({ repository, target }, values) => {
    const reference = operandRef(target)
    const sync = isRef(target) ? target.ref.sync : null
    const setUpstream = !sync?.upstream || sync.isGone
    const force = values.mode === "force"
    const remote = repository.remote ?? "origin"
    return {
      argv: [
        "git",
        "push",
        ...(force ? ["--force-with-lease", "--force-if-includes"] : []),
        ...(setUpstream ? ["--set-upstream"] : []),
        remote,
        reference,
      ],
      command: "push_ref",
      args: {
        reference,
        options: { remote, force, setUpstream, delete: false },
      },
    }
  },
}

const pushTag: Operation = {
  id: "pushTag",
  icon: ArrowUpFromLine,
  group: "sync",
  applicable: ({ repository, target }) =>
    Boolean(repository.remote) && target.kind === "tag",
  label: () => "Push tag",
  description: ({ repository, target }) =>
    `This sends ${operandName(target)} to ${repository.remote}.`,
  blocks: () => [],
  warnings: () => [],
  action: () => "Push tag",
  plan: ({ repository, target }) => {
    const reference = `refs/tags/${operandName(target)}`
    const remote = repository.remote ?? "origin"
    return {
      argv: ["git", "push", remote, reference],
      command: "push_ref",
      args: {
        reference,
        options: { remote, force: false, setUpstream: false, delete: false },
      },
    }
  },
}

const pull: Operation = {
  id: "pull",
  icon: ArrowDownToLine,
  group: "sync",
  applicable: ({ target }) =>
    target.kind === "branch" &&
    Boolean(target.ref.sync?.upstream) &&
    !target.ref.sync?.isGone,
  label: ({ target }) => ({
    before: "Fast-forward to ",
    name: isRef(target) ? (target.ref.sync?.upstream ?? "") : "",
  }),
  unavailable: ({ target }) => {
    const sync = isRef(target) ? target.ref.sync : null
    if (!sync) {
      return null
    }
    if (sync.behind === 0) {
      return "Nothing to fast-forward"
    }
    return sync.ahead > 0 ?
        { before: "Diverged from ", name: sync.upstream ?? "" }
      : null
  },
  description: ({ target }) =>
    `This fetches ${isRef(target) ? target.ref.sync?.upstream : ""} and moves ${operandName(target)} up to it without creating a merge.`,
  blocks: ({ target }, state) => {
    const sync = isRef(target) ? target.ref.sync : null
    return [
      ...(sync && sync.behind === 0 ?
        [
          {
            reason: `${operandName(target)} already has everything on ${sync.upstream}`,
          },
        ]
      : []),
      ...(sync && sync.ahead > 0 && sync.behind > 0 ?
        [
          {
            reason: `${operandName(target)} and ${sync.upstream} have both moved, which needs a merge or a rebase`,
          },
        ]
      : []),
      ...worktreeBlocks(state, operandName(target)),
    ]
  },
  needs: ({ target }) => ({ branch: operandName(target) }),
  warnings: () => [],
  action: () => "Fast-forward",
  plan: ({ target }) => ({
    argv: [
      "git",
      "fetch",
      "&&",
      "git",
      "merge",
      "--ff-only",
      `${operandName(target)}@{upstream}`,
    ],
    command: "pull_branch",
    args: { branch: operandName(target) },
  }),
}

type MergeOperands = {
  into: string
  kind: Operand["kind"]
  name: string
  reference: string
}

function mergeOperation<Request extends OperationRequest>(
  id: string,
  group: OperationGroup,
  mergeOperands: (request: Request) => MergeOperands | null,
  menu: Pick<Operation, "applicable" | "label">,
) {
  return {
    id,
    icon: GitMerge,
    group,
    ...menu,
    title: (request) => {
      const operands = mergeOperands(request)!
      return `Merge ${operands.name} into ${operands.into}`
    },
    description: (request) => {
      const operands = mergeOperands(request)
      return `This replays ${operands?.name} on top of ${operands?.into} and records the result there.`
    },
    fields: (request, values) => [
      {
        key: "mode",
        kind: "choice",
        label: "Merge style",
        choices: [
          {
            value: "default",
            label: "Merge",
            description:
              "Fast-forwards when it can, otherwise records a merge commit.",
          },
          {
            value: "noFastForward",
            label: "Always create a merge commit",
            description:
              "Keeps the merge visible in the graph even when a fast-forward was possible.",
          },
          {
            value: "fastForwardOnly",
            label: "Fast-forward only",
            description: "Refuses the merge when it would need a merge commit.",
          },
          {
            value: "squash",
            label: "Squash",
            description:
              "Records the combined change as one commit, leaving the history flat.",
          },
        ],
      },
      // Git leaves a squash staged and uncommitted, so the message it needs is asked for up front rather than
      // left as a half-finished merge in the working tree.
      ...(values.mode === "squash" ?
        [
          {
            key: "message",
            kind: "text" as const,
            label: "Commit message",
            placeholder: `What ${mergeOperands(request)?.name ?? "the branch"} does`,
          },
        ]
      : []),
    ],
    blocks: (request, state, values) => {
      const operands = mergeOperands(request)
      if (!operands) {
        return [{ reason: "nothing to merge" }]
      }
      return [
        ...(operands.kind === "branch" && operands.name === operands.into ?
          [{ reason: "a branch cannot merge into itself" }]
        : []),
        ...(values.mode === "squash" && !values.message?.trim() ?
          [{ reason: "write the commit message" }]
        : []),
        ...worktreeBlocks(state, operands.into),
      ]
    },
    needs: (request, values, branchSha) => {
      const operands = mergeOperands(request)
      if (!operands) {
        return {}
      }
      const into = `refs/heads/${operands.into}`
      return {
        branch: operands.into,
        ...(branchSha ?
          {
            prediction: {
              kind: "merge" as const,
              source: operands.reference,
              into: branchSha,
            },
          }
        : {}),
        ...(values.mode === "fastForwardOnly" ?
          { mergeBase: [into, operands.reference] as [string, string] }
        : {}),
      }
    },
    warnings: (request, state, values) => {
      const operands = mergeOperands(request)
      const landing =
        values.mode === "squash" ?
          `The squash is undone when that happens, so nothing lands on ${operands?.into}.`
        : `The merge is undone when that happens, so ${operands?.into} stays where it is.`
      return [
        ...predictionWarnings(state, "Merging", landing),
        ...((
          values.mode === "fastForwardOnly" &&
          state.mergeBase &&
          state.branch?.sha &&
          state.mergeBase !== state.branch.sha
        ) ?
          [
            {
              message: `${operands?.into} has commits ${operands?.name} does not, so there is no fast-forward to make and Git refuses this merge.`,
            },
          ]
        : []),
        ...(values.mode === "squash" ?
          [
            {
              message: `The squash commit does not record ${operands?.name} as a parent, so Git still counts it as unmerged afterwards.`,
            },
          ]
        : []),
      ]
    },
    action: () => "Merge",
    plan: (request, values) => {
      const operands = mergeOperands(request)!
      const message = values.message?.trim() ?? ""
      const style =
        {
          default: [],
          noFastForward: ["--no-ff"],
          fastForwardOnly: ["--ff-only"],
          squash: ["--squash"],
        }[values.mode] ?? []
      return {
        argv:
          values.mode === "squash" ?
            [
              "git",
              "merge",
              "--squash",
              operands.reference,
              "&&",
              "git",
              "commit",
              "--message",
              message,
            ]
          : ["git", "merge", "--no-edit", ...style, operands.reference],
        command: "merge_ref",
        args: {
          source: operands.reference,
          into: operands.into,
          options: { mode: values.mode, message: message || null },
        },
      }
    },
  } satisfies Operation<Request>
}

function selectedMergeOperands({ source, target }: OperationRequest) {
  return source && !sameOperand(source, target) && target.kind === "branch" ?
      {
        into: operandName(target),
        kind: source.kind,
        name: operandName(source),
        reference: operandRef(source),
      }
    : null
}

const mergeSelectedHere = mergeOperation(
  "mergeSelectedHere",
  "selection",
  selectedMergeOperands,
  {
    applicable: (request) => Boolean(selectedMergeOperands(request)),
    label: () => "Merge into this branch",
  },
)

const mergeInto: BranchOperation = {
  ...mergeOperation<PickedBranchRequest>(
    "mergeInto",
    "integrate",
    ({ target, into }) => ({
      into: into.branch,
      kind: target.kind,
      name: operandName(target),
      reference: operandRef(target),
    }),
    {
      applicable: ({ target }) => isRef(target) || isCommits(target),
      label: () => "Merge into",
    },
  ),
  picksBranch: true,
}

const rebaseOnto: Operation = {
  id: "rebaseOnto",
  icon: GitGraph,
  group: "selection",
  applicable: (request) =>
    Boolean(rebaseSource(request)) &&
    (isRef(request.target) || isCommits(request.target)) &&
    !sameOperand(request.source, request.target),
  label: ({ target }) =>
    `Rebase onto this ${isRef(target) ? REF_LABELS[target.kind].toLowerCase() : "commit"}`,
  title: (request) => {
    const source = rebaseSource(request)!
    const moved = source.commits ? ` (${commitCount(source.commits)})` : ""
    return `Rebase ${source.branch}${moved} onto ${operandName(request.target)}`
  },
  description: (request) =>
    `This replays the moved commits on ${operandName(request.target)} and leaves ${rebaseSource(request)?.branch} on the result.`,
  fields: ({ source }) =>
    branchChoiceField(source?.kind === "commits" ? source.branches : []),
  blocks: (request, state, values) => {
    const source = rebaseSource(request, values)!
    const { target } = request
    const blocks: Block[] = []
    if (source.commits && !source.base) {
      blocks.push({ reason: "the oldest selected commit has no parent" })
    }
    if (source.commits?.some((commit) => commit.hash === operandSha(target))) {
      blocks.push({ reason: "the target is inside the selection" })
    }
    if (source.base?.hash === operandSha(target)) {
      blocks.push({ reason: "the selection already starts at the target" })
    }
    if (
      !source.commits &&
      state.mergeBase &&
      state.mergeBase === operandSha(target)
    ) {
      blocks.push({
        reason: `${source.branch} already sits on ${operandName(target)}`,
      })
    }
    if (
      state.branch?.worktreePath &&
      !state.branch.isCurrentWorktree &&
      state.prediction?.outcome === "conflicts"
    ) {
      blocks.push({
        reason: "conflicts would leave another worktree mid-rebase",
      })
    }
    return [...blocks, ...worktreeBlocks(state, source.branch)]
  },
  needs: (request, values, branchSha) => {
    const source = rebaseSource(request, values)!
    const onto = operandRef(request.target)
    const upstream = source.commits ? source.base?.hash : undefined
    const branch = `refs/heads/${source.branch}`
    return {
      branch: source.branch,
      ...(source.commits ?
        {}
      : { mergeBase: [branch, onto] as [string, string] }),
      ...(upstream && branchSha ?
        {
          prediction: {
            kind: "rebase" as const,
            branch: branchSha,
            onto,
            upstream,
          },
        }
      : {}),
    }
  },
  warnings: (request, state, values) => [
    ...predictionWarnings(
      state,
      "Replaying",
      `The rebase is undone when that happens, so ${rebaseSource(request, values)?.branch} stays where it is.`,
    ),
    ...((
      rebaseSource(request)?.commits?.some(
        (commit) => commit.parents.length > 1,
      )
    ) ?
      [
        {
          message:
            "The selection contains a merge commit, which will be flattened into a linear sequence.",
        },
      ]
    : []),
  ],
  action: () => "Rebase",
  plan: (request, values, state) => {
    const source = rebaseSource(request, values)!
    const onto = operandRef(request.target)
    const upstream =
      source.commits ? source.base!.hash : (state.mergeBase ?? "")
    return {
      argv: [
        "git",
        "rebase",
        "--onto",
        onto,
        upstream.slice(0, 8),
        source.branch,
      ],
      command: "rebase_onto",
      args: { onto, upstream, branch: source.branch },
    }
  },
}

const dropCommits: Operation = {
  id: "dropCommits",
  icon: Scissors,
  group: "danger",
  destructive: true,
  applicable: ({ source, target }) =>
    isCommits(target) &&
    sameOperand(source, target) &&
    target.branches.length > 0,
  label: ({ target }) => ({
    before: "Remove from ",
    name: (target as CommitSelection).branches[0].branch,
  }),
  description: ({ target }) =>
    `This rewrites ${(target as CommitSelection).branches[0].branch} without the selected ${commitCount((target as CommitSelection).commits)}. Everything after them is replayed.`,
  fields: ({ target }) =>
    branchChoiceField((target as CommitSelection).branches),
  blocks: ({ target }, state, values) => {
    const selection = target as CommitSelection
    return [
      ...(selection.base ?
        []
      : [{ reason: "the oldest selected commit has no parent" }]),
      ...worktreeBlocks(state, droppedBranch(selection, values)),
    ]
  },
  needs: ({ target }, values, branchSha) => {
    const selection = target as CommitSelection
    const branch = droppedBranch(selection, values)
    return {
      branch,
      ...(selection.base && branchSha ?
        {
          prediction: {
            kind: "rebase" as const,
            branch: branchSha,
            onto: selection.base.hash,
            upstream: selection.tip.hash,
          },
        }
      : {}),
    }
  },
  warnings: ({ target }, state, values) => [
    ...predictionWarnings(
      state,
      "Replaying",
      `The rewrite is undone when that happens, so ${droppedBranch(target as CommitSelection, values)} stays where it is.`,
    ),
    ...((
      (target as CommitSelection).commits.some(
        (commit) => commit.parents.length > 1,
      )
    ) ?
      [
        {
          message:
            "The selection contains a merge commit, which will be flattened into a linear sequence.",
        },
      ]
    : []),
  ],
  action: () => "Remove commits",
  plan: ({ target }, values) => {
    const selection = target as CommitSelection
    const branch = droppedBranch(selection, values)
    return {
      argv: [
        "git",
        "rebase",
        "--onto",
        selection.base!.hash.slice(0, 8),
        selection.tip.hash.slice(0, 8),
        branch,
      ],
      command: "rebase_onto",
      args: {
        onto: selection.base!.hash,
        upstream: selection.tip.hash,
        branch,
      },
    }
  },
}

function droppedBranch(selection: CommitSelection, values: Values) {
  return (
    selection.branches.find((candidate) => candidate.branch === values.branch)
      ?.branch ?? selection.branches[0].branch
  )
}

function containsTip(target: CommitSelection, state: OperationState) {
  return target.commits.some((commit) => commit.hash === state.branch?.sha)
}

const cherryPick: BranchOperation = {
  id: "cherryPick",
  icon: Copy,
  group: "integrate",
  picksBranch: true,
  applicable: ({ target }) => isCommits(target) && Boolean(target.base),
  label: () => "Cherry-pick onto",
  title: (request) =>
    `Cherry-pick ${commitCount((request.target as CommitSelection).commits)} onto ${intoBranch(request)}`,
  description: (request) =>
    `This replays the selected ${commitCount((request.target as CommitSelection).commits)} as new commits on ${intoBranch(request)}.`,
  blocks: (request, state) => [
    ...worktreeBlocks(state, intoBranch(request)),
    ...(containsTip(request.target as CommitSelection, state) ?
      [{ reason: `the selection already ends at ${intoBranch(request)}` }]
    : []),
    ...(containsMerge(request.target) ?
      [{ reason: "cherry-picking a merge commit needs a mainline to keep" }]
    : []),
    ...predictedFailureBlocks(request, state),
  ],
  needs: (request, _values, branchSha) => {
    const selection = request.target as CommitSelection
    const into = intoBranch(request)
    return selection.base && branchSha ?
        {
          branch: into,
          prediction: {
            kind: "cherryPick",
            base: selection.base.hash,
            onto: branchSha,
            tip: selection.tip.hash,
          },
        }
      : { branch: into }
  },
  warnings: (request, state) =>
    predictedStopWarnings(request, state, "Cherry-picking"),
  action: () => "Cherry-pick",
  plan: (request) => {
    const selection = request.target as CommitSelection
    return {
      argv: [
        "git",
        "cherry-pick",
        `${selection.base!.hash.slice(0, 8)}..${selection.tip.hash.slice(0, 8)}`,
      ],
      command: "cherry_pick_range",
      args: {
        base: selection.base!.hash,
        tip: selection.tip.hash,
        into: intoBranch(request),
      },
    }
  },
}

const revert: BranchOperation = {
  id: "revert",
  icon: Undo2,
  group: "integrate",
  picksBranch: true,
  applicable: ({ target }) => isCommits(target) && Boolean(target.base),
  label: () => "Revert on",
  title: (request) =>
    `Revert ${commitCount((request.target as CommitSelection).commits)} on ${intoBranch(request)}`,
  description: (request) =>
    `This adds commits to ${intoBranch(request)} that undo the selected ${commitCount((request.target as CommitSelection).commits)}, leaving the originals in place.`,
  blocks: (request, state) => [
    ...worktreeBlocks(state, intoBranch(request)),
    ...(containsMerge(request.target) ?
      [{ reason: "reverting a merge commit needs a mainline to keep" }]
    : []),
    ...predictedFailureBlocks(request, state),
  ],
  needs: (request, _values, branchSha) => {
    const selection = request.target as CommitSelection
    const into = intoBranch(request)
    return selection.base && branchSha ?
        {
          branch: into,
          prediction: {
            kind: "revert",
            base: selection.base.hash,
            onto: branchSha,
            tip: selection.tip.hash,
          },
        }
      : { branch: into }
  },
  warnings: (request, state) =>
    predictedStopWarnings(request, state, "Undoing"),
  action: () => "Revert",
  plan: (request) => {
    const selection = request.target as CommitSelection
    return {
      argv: [
        "git",
        "revert",
        "--no-edit",
        `${selection.base!.hash.slice(0, 8)}..${selection.tip.hash.slice(0, 8)}`,
      ],
      command: "revert_range",
      args: {
        base: selection.base!.hash,
        tip: selection.tip.hash,
        into: intoBranch(request),
      },
    }
  },
}

// A branch checked out nowhere has no files to keep or discard, so resetting it only moves the branch.
function resetsFiles({ into }: PickedBranchRequest) {
  return into.worktreePath !== null
}

const resetBranch: BranchOperation = {
  id: "resetBranch",
  group: "danger",
  icon: Undo2,
  destructive: true,
  picksBranch: true,
  applicable: ({ target }) => isSingleCommit(target),
  label: () => "Reset a branch to here",
  title: (request) =>
    `Reset ${intoBranch(request)} to ${operandName(request.target)}`,
  description: (request) =>
    resetsFiles(request) ?
      `This moves ${intoBranch(request)} to ${operandName(request.target)} without replaying anything.`
    : `This moves ${intoBranch(request)} to ${operandName(request.target)}. It is not checked out anywhere, so no files change.`,
  fields: (request) =>
    resetsFiles(request) ?
      [
        {
          key: "mode",
          kind: "choice",
          label: "What happens to the difference",
          choices: [
            {
              value: "mixed",
              label: "Keep as uncommitted changes",
              description: "Leaves the files as they are and unstages them.",
            },
            {
              value: "soft",
              label: "Keep staged",
              description:
                "Leaves the files as they are with the difference staged.",
            },
            {
              value: "hard",
              label: "Discard",
              description:
                "Overwrites the working tree. Uncommitted work is lost and cannot be undone.",
            },
          ],
        },
      ]
    : [],
  needs: (request) => ({ branch: intoBranch(request) }),
  blocks: (request, state) =>
    state.branch?.pendingOperation ?
      [
        {
          reason: `${intoBranch(request)} is ${PENDING_OPERATION_LABELS[state.branch.pendingOperation]}`,
        },
      ]
    : [],
  warnings: (request, state, values) => {
    if (!resetsFiles(request)) {
      return []
    }
    if (values.mode === "hard") {
      return state.branch?.isDirty ?
          [
            {
              message: `The uncommitted changes where ${intoBranch(request)} is checked out will be discarded, and undo cannot bring them back.`,
            },
          ]
        : []
    }
    return [
      {
        message: `Everything between ${operandName(request.target)} and ${intoBranch(request)} is left in the working tree where ${intoBranch(request)} is checked out, so it ends up with uncommitted changes.`,
      },
    ]
  },
  action: () => "Reset",
  plan: (request, values) => ({
    argv:
      resetsFiles(request) ?
        ["git", "reset", `--${values.mode}`, operandRef(request.target)]
      : [
          "git",
          "branch",
          "--force",
          intoBranch(request),
          operandRef(request.target),
        ],
    command: "reset_branch",
    args: {
      target: operandRef(request.target),
      mode: values.mode ?? "mixed",
      moveOnly: !resetsFiles(request),
      branch: intoBranch(request),
    },
  }),
}

const createBranch: Operation = {
  id: "createBranch",
  icon: GitBranch,
  group: "refs",
  // A branch made from a remote ref tracks it, which a branch made from the commit underneath would not.
  applicable: ({ target }) => isTrackable(target) || isSingleCommit(target),
  label: ({ target }) =>
    isTrackable(target) ? "Create tracking branch" : "Create branch here",
  description: ({ target }) =>
    `The new branch starts at ${operandName(target)}.`,
  fields: () => [
    {
      key: "name",
      kind: "text",
      label: "Branch name",
      placeholder: "feature/name",
    },
    {
      initial: true,
      key: "checkout",
      kind: "toggle",
      label: "Check out the new branch",
    },
  ],
  warnings: () => [],
  blocks: ({ repository }, _state, values) => [
    ...(values.name.trim() ? [] : [{ reason: "name the branch" }]),
    ...(flag(values, "checkout") && repository.pendingOperation ?
      [
        {
          reason: `this worktree is ${PENDING_OPERATION_LABELS[repository.pendingOperation]}`,
        },
      ]
    : []),
    ...(flag(values, "checkout") && repository.isDirty ?
      [{ reason: "this worktree has uncommitted changes" }]
    : []),
  ],
  action: () => "Create branch",
  plan: ({ target }, values) => {
    const name = values.name.trim()
    const startPoint = operandRef(target)
    const track = isTrackable(target)
    const checkout = flag(values, "checkout")
    return {
      argv:
        checkout ?
          [
            "git",
            "switch",
            "-c",
            name,
            ...(track ? ["--track"] : []),
            startPoint,
          ]
        : ["git", "branch", ...(track ? ["--track"] : []), name, startPoint],
      command: "create_branch",
      args: { name, startPoint, options: { checkout, track } },
    }
  },
}

function isCaseOnlyRename(branch: string, name: string) {
  return (
    branch !== name &&
    branch.toLowerCase() === name.toLowerCase() &&
    branch.slice(0, branch.lastIndexOf("/") + 1) ===
      name.slice(0, name.lastIndexOf("/") + 1)
  )
}

const renameBranch: Operation = {
  id: "renameBranch",
  icon: Pencil,
  group: "refs",
  applicable: ({ target }) => target.kind === "branch",
  label: () => "Rename",
  description: ({ target }) =>
    `Anything tracking ${operandName(target)} keeps pointing at the old name on the remote.`,
  fields: ({ target }) => [
    {
      initial: operandName(target),
      key: "name",
      kind: "text",
      label: "New name",
    },
  ],
  blocks: (_request, _state, values) =>
    values.name.trim() ? [] : [{ reason: "name the branch" }],
  warnings: () => [],
  action: () => "Rename",
  plan: ({ target }, values) => {
    const branch = operandName(target)
    const name = values.name.trim()
    const temporary = `${branch}-renaming`
    return {
      argv:
        isCaseOnlyRename(branch, name) ?
          [
            "git",
            "branch",
            "--move",
            branch,
            temporary,
            "&&",
            "git",
            "branch",
            "--move",
            temporary,
            name,
          ]
        : ["git", "branch", "--move", branch, name],
      command: "rename_branch",
      args: { branch, name },
    }
  },
}

const createTag: Operation = {
  id: "createTag",
  icon: Tag,
  group: "refs",
  applicable: ({ target }) => isSingleCommit(target),
  label: () => "Create tag here",
  description: ({ target }) =>
    `The tag marks ${operandName(target)} and does not move with the branch.`,
  fields: () => [
    { key: "name", kind: "text", label: "Tag name", placeholder: "v1.0.0" },
    {
      key: "message",
      kind: "text",
      label: "Message",
      placeholder: "Leave empty for a lightweight tag",
    },
  ],
  blocks: (_request, _state, values) =>
    values.name.trim() ? [] : [{ reason: "name the tag" }],
  warnings: () => [],
  action: () => "Create tag",
  plan: ({ target }, values) => {
    const name = values.name.trim()
    const message = values.message.trim()
    return {
      argv: [
        "git",
        "tag",
        ...(message ? ["--annotate", "--message", message] : []),
        name,
        operandRef(target),
      ],
      command: "create_tag",
      args: { name, target: operandRef(target), message: message || null },
    }
  },
}

const deleteBranch: Operation = {
  id: "deleteBranch",
  icon: Trash2,
  group: "danger",
  destructive: true,
  applicable: ({ target }) => target.kind === "branch",
  label: () => "Delete branch",
  unavailable: ({ target }) => {
    if (!isRef(target)) {
      return null
    }
    const [worktree] = target.ref.worktrees
    return (
      worktree ?
        { before: "Checked out in ", kind: "worktree", name: worktree.name }
      : target.ref.checkedOut ? "Checked out here"
      : null
    )
  },
  description: ({ target }) =>
    `This deletes the local branch ${operandName(target)}. The commits stay until Git collects them.`,
  blocks: () => [],
  warnings: ({ target }) => {
    const sync = isRef(target) ? target.ref.sync : null
    const tracked = Boolean(sync?.upstream) && !sync?.isGone
    if (!sync || (tracked && sync.ahead === 0)) {
      return []
    }
    return [
      {
        message:
          tracked ?
            `${operandName(target)} has ${sync.ahead} commit${sync.ahead === 1 ? "" : "s"} that ${sync.upstream} does not have.`
          : `${operandName(target)} is not on any remote.`,
      },
    ]
  },
  action: () => "Delete branch",
  plan: ({ target }) => ({
    argv: ["git", "branch", "--delete", "--force", operandName(target)],
    command: "delete_branch",
    args: { branch: operandName(target), remoteTracking: false },
  }),
}

const deleteTag: Operation = {
  id: "deleteTag",
  group: "danger",
  icon: Trash2,
  destructive: true,
  applicable: ({ target }) => target.kind === "tag",
  label: () => "Delete tag",
  description: ({ target }) =>
    `This deletes the local tag ${operandName(target)}.`,
  blocks: () => [],
  warnings: () => [],
  action: () => "Delete tag",
  plan: ({ target }) => ({
    argv: ["git", "tag", "--delete", operandName(target)],
    command: "delete_tag",
    args: { name: operandName(target) },
  }),
}

const deleteRemoteRef: Operation = {
  id: "deleteRemoteRef",
  group: "danger",
  icon: Trash2,
  destructive: true,
  // The remote comes from the ref itself: with more than one remote configured, assuming the repository's
  // primary one would delete a same-named branch on the wrong remote.
  applicable: ({ target }) =>
    target.kind === "remote" &&
    remoteBranchName(target.ref) !== null &&
    remoteBranchName(target.ref) !== "HEAD",
  label: () => "Delete from the remote",
  description: ({ target }) =>
    `This deletes ${operandName(target)} for everyone who uses the remote.`,
  blocks: () => [],
  warnings: () => [
    { message: "Deleting a branch on the remote cannot be undone from here." },
  ],
  action: () => "Delete on remote",
  plan: ({ target }) => {
    const ref = (target as RefSelection).ref
    const remote = ref.remote ?? ""
    const reference = `refs/heads/${remoteBranchName(ref) ?? ""}`
    return {
      argv: ["git", "push", remote, "--delete", reference],
      command: "push_ref",
      args: {
        reference,
        options: { remote, force: false, setUpstream: false, delete: true },
      },
    }
  },
}

const deleteOrphanedRemoteRef: Operation = {
  id: "deleteOrphanedRemoteRef",
  group: "danger",
  icon: Trash2,
  destructive: true,
  applicable: ({ target }) =>
    target.kind === "remote" && target.ref.remote === null,
  label: () => "Delete local copy",
  description: ({ target }) =>
    `This deletes the tracking ref ${operandName(target)} from this repository only.`,
  blocks: () => [],
  warnings: () => [],
  action: () => "Delete local copy",
  plan: ({ target }) => ({
    argv: ["git", "branch", "--delete", "--remotes", "--", operandName(target)],
    command: "delete_branch",
    args: { branch: operandName(target), remoteTracking: true },
  }),
}

const stashChanges: Operation = {
  id: "stashChanges",
  icon: ArrowDownToLine,
  group: "refs",
  applicable: ({ repository, target }) =>
    target.kind === "worktree" && repository.isDirty,
  label: () => "Stash the uncommitted changes",
  description: () =>
    "This sets the working tree back to the last commit and keeps the changes in the stash.",
  fields: () => [
    {
      key: "message",
      kind: "text",
      label: "Message",
      placeholder: "Describe the work in progress",
    },
    { key: "untracked", kind: "toggle", label: "Include untracked files" },
  ],
  blocks: ({ repository }) =>
    repository.pendingOperation ?
      [
        {
          reason: `this worktree is ${PENDING_OPERATION_LABELS[repository.pendingOperation]}`,
        },
      ]
    : [],
  warnings: () => [],
  action: () => "Stash",
  plan: (_request, values) => ({
    argv: [
      "git",
      "stash",
      "push",
      ...(flag(values, "untracked") ? ["--include-untracked"] : []),
      ...(values.message.trim() ? ["--message", values.message.trim()] : []),
    ],
    command: "stash_changes",
    args: {
      message: values.message.trim() || null,
      includeUntracked: flag(values, "untracked"),
    },
  }),
}

function stashOperation(
  id: string,
  action: string,
  label: string,
  describe: (name: string) => string,
  destructive?: boolean,
): Operation {
  return {
    id,
    icon: destructive ? Trash2 : ArrowUpFromLine,
    group: destructive ? "danger" : "integrate",
    destructive,
    applicable: ({ target }) => target.kind === "stash",
    label: () => label,
    description: ({ target }) => describe(operandName(target)),
    blocks: ({ repository }) => [
      ...(repository.pendingOperation ?
        [
          {
            reason: `this worktree is ${PENDING_OPERATION_LABELS[repository.pendingOperation]}`,
          },
        ]
      : []),
      ...(action !== "drop" && repository.isDirty ?
        [{ reason: "this worktree has uncommitted changes" }]
      : []),
    ],
    // Restoring a stash is a merge of it into the checkout, which is what makes it predictable.
    needs: ({ repository, target }) =>
      action === "drop" || !repository.headSha ?
        {}
      : {
          prediction: {
            kind: "merge",
            source: operandSha(target),
            into: repository.headSha,
          },
        },
    warnings: ({ target }, state) =>
      action === "drop" ?
        [
          {
            message: `Dropping ${operandName(target)} cannot be undone from here.`,
          },
        ]
      : predictionWarnings(
          state,
          "Restoring",
          action === "pop" ?
            "The files are left with conflict markers to resolve and the entry stays in the stash when that happens."
          : "The files are left with conflict markers to resolve when that happens.",
        ),
    action: () => label,
    plan: ({ target }) => ({
      argv: ["git", "stash", action, operandName(target)],
      command: "stash_action",
      args: { name: operandName(target), sha: operandSha(target), action },
    }),
  }
}

const OPERATIONS: (BranchOperation | (Operation & { picksBranch?: false }))[] =
  [
    checkout,
    push,
    pushTag,
    pull,
    mergeSelectedHere,
    rebaseOnto,
    mergeInto,
    dropCommits,
    cherryPick,
    revert,
    createBranch,
    createTag,
    renameBranch,
    resetBranch,
    stashChanges,
    stashOperation(
      "stashApply",
      "apply",
      "Apply",
      (name) => `This restores the changes in ${name} and keeps the entry.`,
    ),
    stashOperation(
      "stashPop",
      "pop",
      "Restore",
      (name) => `This restores the changes in ${name} and removes the entry.`,
    ),
    stashOperation(
      "stashDrop",
      "drop",
      "Drop",
      (name) => `This deletes ${name} without restoring anything.`,
      true,
    ),
    deleteBranch,
    deleteRemoteRef,
    deleteOrphanedRemoteRef,
    deleteTag,
  ]

function fieldDefault(field: Field) {
  return (
    field.kind === "choice" ? field.choices[0].value
    : field.kind === "toggle" ? String(field.initial ?? false)
    : (field.initial ?? "")
  )
}

// The values are exactly what the shown fields hold, so what the user typed into a field that has since gone
// away is remembered for if it comes back but never reaches the plan.
function fieldValues(fields: Field[], entered: Values): Values {
  return Object.fromEntries(
    fields.map((field) => [
      field.key,
      entered[field.key] ?? fieldDefault(field),
    ]),
  )
}

// A field can appear once another field has a value, so the list and the values it holds settle in two passes.
export function resolveFields<Request extends OperationRequest>(
  operation: Operation<Request>,
  request: Request,
  entered: Values,
) {
  const settling = fieldValues(
    operation.fields?.(request, entered) ?? [],
    entered,
  )
  const fields = operation.fields?.(request, settling) ?? []
  return { fields, values: fieldValues(fields, entered) }
}

export function initialValues<Request extends OperationRequest>(
  operation: Operation<Request>,
  request: Request,
) {
  return resolveFields(operation, request, {}).values
}

export function applicableOperations(
  repository: RepositoryState,
  source: Selection | null,
  target: Operand,
) {
  return OPERATIONS.map((operation) => ({
    operation,
    request: { id: operation.id, repository, source, target },
  }))
    .filter(({ operation, request }) => operation.applicable(request))
    .sort(
      (left, right) =>
        OPERATION_GROUPS.indexOf(left.operation.group) -
        OPERATION_GROUPS.indexOf(right.operation.group),
    )
    .map((entry) => ({
      ...entry,
      unavailable: entry.operation.unavailable?.(entry.request) ?? null,
    }))
}

const predictionCache = new Map<string, Promise<ConflictPrediction>>()

// Every prediction was made against refs that an operation may have just moved.
export function clearConflictPredictions() {
  predictionCache.clear()
}

// Repositories share the page, and the same branch names, so the path is part of the key.
export function predictionKey(repoPath: string, request: PredictionRequest) {
  if (request.kind === "rebase") {
    return `${repoPath} rebase ${request.onto} ${request.upstream} ${request.branch}`
  }
  return request.kind === "merge" ?
      `${repoPath} merge ${request.source} ${request.into}`
    : `${repoPath} ${request.kind} ${request.base} ${request.tip} ${request.onto}`
}

function predictionInvocation(repoPath: string, request: PredictionRequest) {
  if (request.kind === "rebase") {
    return invoke("predict_rebase_conflicts", {
      repoPath,
      branch: request.branch,
      onto: request.onto,
      upstream: request.upstream,
    })
  }
  if (request.kind === "merge") {
    return invoke("predict_merge_conflicts", {
      repoPath,
      source: request.source,
      into: request.into,
    })
  }
  return invoke(
    request.kind === "revert" ?
      "predict_revert_conflicts"
    : "predict_cherry_pick_conflicts",
    { repoPath, base: request.base, onto: request.onto, tip: request.tip },
  )
}

function predict(repoPath: string, request: PredictionRequest) {
  const key = predictionKey(repoPath, request)
  const cached = predictionCache.get(key)
  if (cached) {
    return cached
  }
  // The picker and the dialog it opens ask for the same prediction, often while the first is still running.
  const prediction = predictionInvocation(repoPath, request)
  predictionCache.set(key, prediction)
  prediction.catch(() => {
    if (predictionCache.get(key) === prediction) {
      predictionCache.delete(key)
    }
  })
  return prediction
}

export function operationById(id: string) {
  return OPERATIONS.filter((operation) => !operation.picksBranch).find(
    (operation) => operation.id === id,
  )!
}

export function branchOperationById(id: string) {
  return OPERATIONS.filter((operation) => operation.picksBranch).find(
    (operation) => operation.id === id,
  )!
}

export function predictConflicts(repoPath: string, request: PredictionRequest) {
  return predict(repoPath, request)
}
