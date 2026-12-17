import type { SerializedDockview } from "dockview-react"

import type {
  DiffPanelParams,
  DiffPanelUserPreferences,
  GraphPanelParams,
  GraphPanelUserPreferences,
  WorkingTreePanelParams,
  WorkingTreePanelUserPreferences,
} from "./panel-params"

import type { CommandArgs } from "@workspace/ipc/commands"
import { invoke } from "./ipc"
import { createUserWinningRestore } from "./pending-restore"
import { EMPTY_TREE_REF, WORKTREE_REF } from "@workspace/ipc/constants"

export const REPOSITORY_LAYOUT_VERSION = 1

type PanelParams = {
  name?: unknown
  path?: unknown
  baseRef?: unknown
  baseLabel?: unknown
  headRef?: unknown
  headLabel?: unknown
  mergeBase?: unknown
  selectedCommitHashes?: unknown
  selectedFilePath?: unknown
  message?: unknown
  amend?: unknown
  amendHeadSha?: unknown
  amendBranch?: unknown
  amendHeadMessage?: unknown
  userPreferences?: unknown
}

type SerializedPanel = {
  contentComponent?: unknown
  params?: PanelParams
}

type RestorablePanel = { id: string; api: { setActive(): void } }
type RestorableContainer<Panel extends RestorablePanel> = {
  panels: Panel[]
  activePanel: Panel | undefined
  fromJSON(layout: SerializedDockview): void
  getPanel(id: string): Panel | undefined
  removePanel(panel: Panel): void
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

type Check<Value> = (value: unknown) => value is Value
// A field the panel writes that this cannot read fails the panel, and a failed panel discards the whole
// layout. Naming the checks after the type they read is what keeps a new field from being written before
// it can be read back.
type Checks<Fields> = {
  [Key in keyof Required<Fields>]: Check<Required<Fields>[Key]>
}
type RequiredKeys<Fields> = {
  [Key in keyof Fields]-?: object extends Pick<Fields, Key> ? never : Key
}[keyof Fields]
type Mandatory<Fields> = Record<RequiredKeys<Fields>, true>

const isString: Check<string> = (value) => typeof value === "string"
export const isBoolean: Check<boolean> = (value) => typeof value === "boolean"

const DIFF_PREFERENCE_MANDATORY =
  {} satisfies Mandatory<DiffPanelUserPreferences>
const GRAPH_PREFERENCE_MANDATORY =
  {} satisfies Mandatory<GraphPanelUserPreferences>
const DIFF_PARAM_MANDATORY = {
  baseRef: true,
  headRef: true,
  name: true,
  path: true,
} satisfies Mandatory<DiffPanelParams>
const GRAPH_PARAM_MANDATORY = {
  name: true,
  path: true,
} satisfies Mandatory<GraphPanelParams>
const WORKING_TREE_PREFERENCE_MANDATORY =
  {} satisfies Mandatory<WorkingTreePanelUserPreferences>
const WORKING_TREE_PARAM_MANDATORY = {
  name: true,
  path: true,
} satisfies Mandatory<WorkingTreePanelParams>

// A guard may narrow to less than the field allows and still satisfy it, so the values of a field that is
// a union are listed against the union itself rather than repeated inside a guard.
const DIFF_MODES = { split: true, unified: true } satisfies Record<
  | NonNullable<DiffPanelUserPreferences["mode"]>
  | NonNullable<WorkingTreePanelUserPreferences["mode"]>,
  true
>
const isDiffMode = (value: unknown): value is keyof typeof DIFF_MODES =>
  typeof value === "string" && Object.hasOwn(DIFF_MODES, value)

export const DIFF_PREFERENCE_CHECKS = {
  excludedFileTypes: (value): value is string[] =>
    Array.isArray(value) &&
    value.every((type) => isString(type) && type.length > 0),
  fileTreeOpen: isBoolean,
  hideUnchangedRenames: isBoolean,
  hideViewed: isBoolean,
  ignoreWhitespace: isBoolean,
  mode: isDiffMode,
  wrap: isBoolean,
} satisfies Checks<DiffPanelUserPreferences>

export const WORKING_TREE_PREFERENCE_CHECKS = {
  fileTreeOpen: isBoolean,
  mode: isDiffMode,
  wrap: isBoolean,
} satisfies Checks<WorkingTreePanelUserPreferences>

const GRAPH_PREFERENCE_CHECKS = {
  collapseUnmarked: isBoolean,
  columnWidths: (value): value is Record<string, number> =>
    isObject(value) &&
    Object.values(value).every(
      (width) =>
        typeof width === "number" && Number.isFinite(width) && width > 0,
    ),
  detailsExpanded: isBoolean,
} satisfies Checks<GraphPanelUserPreferences>

const DIFF_PARAM_CHECKS = {
  name: isString,
  path: isString,
  baseRef: isString,
  baseLabel: isString,
  headRef: isString,
  headLabel: isString,
  mergeBase: isBoolean,
  selectedFilePath: (value): value is string | null =>
    value === null || isString(value),
  userPreferences: (value): value is DiffPanelUserPreferences =>
    validFields(value, DIFF_PREFERENCE_CHECKS, DIFF_PREFERENCE_MANDATORY),
} satisfies Checks<DiffPanelParams>

const GRAPH_PARAM_CHECKS = {
  name: isString,
  path: isString,
  selectedCommitHashes: (value): value is string[] =>
    Array.isArray(value) && value.every(isString),
  userPreferences: (value): value is GraphPanelUserPreferences =>
    validFields(value, GRAPH_PREFERENCE_CHECKS, GRAPH_PREFERENCE_MANDATORY),
} satisfies Checks<GraphPanelParams>

const WORKING_TREE_PARAM_CHECKS = {
  name: isString,
  path: isString,
  message: isString,
  amend: isBoolean,
  amendHeadSha: (value): value is string | null =>
    value === null || isString(value),
  amendBranch: (value): value is string | null =>
    value === null || isString(value),
  amendHeadMessage: (value): value is string | null =>
    value === null || isString(value),
  selectedFilePath: (value): value is string | null =>
    value === null || isString(value),
  userPreferences: (value): value is WorkingTreePanelUserPreferences =>
    validFields(
      value,
      WORKING_TREE_PREFERENCE_CHECKS,
      WORKING_TREE_PREFERENCE_MANDATORY,
    ),
} satisfies Checks<WorkingTreePanelParams>

function validFields(
  value: unknown,
  checks: Record<string, Check<unknown>>,
  mandatory: Record<string, true>,
) {
  if (!isObject(value)) {
    return false
  }
  return (
    Object.keys(mandatory).every((key) => value[key] !== undefined) &&
    Object.entries(value).every(
      ([key, field]) => Object.hasOwn(checks, key) && checks[key](field),
    )
  )
}

function validGraphParams(params: PanelParams) {
  return validFields(params, GRAPH_PARAM_CHECKS, GRAPH_PARAM_MANDATORY)
}

function validDiffParams(params: PanelParams) {
  return validFields(params, DIFF_PARAM_CHECKS, DIFF_PARAM_MANDATORY)
}

function validWorkingTreeParams(params: PanelParams) {
  return validFields(
    params,
    WORKING_TREE_PARAM_CHECKS,
    WORKING_TREE_PARAM_MANDATORY,
  )
}

const PANEL_PARAM_VALIDATORS = {
  diff: validDiffParams,
  graph: validGraphParams,
  "working-tree": validWorkingTreeParams,
}

function isPanelComponent(
  value: unknown,
): value is keyof typeof PANEL_PARAM_VALIDATORS {
  return (
    typeof value === "string" && Object.hasOwn(PANEL_PARAM_VALIDATORS, value)
  )
}

export function usableRepositoryLayout(
  value: unknown,
): SerializedDockview | null {
  if (
    !isObject(value) ||
    value.version !== REPOSITORY_LAYOUT_VERSION ||
    !isObject(value.layout)
  ) {
    return null
  }
  const layout = value.layout as unknown as SerializedDockview
  const root = isObject(layout.grid) ? layout.grid.root : null
  if (
    !isObject(root) ||
    root.type !== "branch" ||
    !Array.isArray(root.data) ||
    !isObject(layout.panels) ||
    Object.keys(layout.panels).length === 0
  ) {
    return null
  }
  for (const panel of Object.values(layout.panels)) {
    const serialized = panel as SerializedPanel
    if (!isPanelComponent(serialized.contentComponent)) {
      return null
    }
    const params = serialized.params
    if (
      !params ||
      typeof params.name !== "string" ||
      typeof params.path !== "string"
    ) {
      return null
    }
    if (!PANEL_PARAM_VALIDATORS[serialized.contentComponent](params)) {
      return null
    }
  }
  return layout
}

export async function closeRepositoryWindowAfterSaving(
  event: { preventDefault(): void },
  flush: () => Promise<void>,
  destroy: () => Promise<void>,
  saveTimeout = 1_000,
) {
  event.preventDefault()
  let timeout: ReturnType<typeof globalThis.setTimeout> | undefined
  try {
    await Promise.race([
      Promise.resolve()
        .then(flush)
        .catch(() => undefined),
      new Promise<void>((resolve) => {
        timeout = globalThis.setTimeout(resolve, saveTimeout)
      }),
    ])
  } finally {
    globalThis.clearTimeout(timeout)
    await destroy()
  }
}

export function saveProjectLayout(
  args: CommandArgs<"save_project_layout">,
  keepalive?: boolean,
) {
  return invoke("save_project_layout", args, { keepalive })
}

export function repositoryLayoutSaveScheduler<Snapshot>(
  capture: () => Snapshot | null,
  save: (snapshot: Snapshot, keepalive?: boolean) => Promise<unknown>,
  onError: (error: unknown) => void,
  beforeCapture: () => void = () => undefined,
) {
  let timeout: ReturnType<typeof globalThis.setTimeout> | undefined
  let saveChain = Promise.resolve()
  let normalSavesPending = 0
  let pageHideVersion = 0
  let disposed = false
  let lastSnapshot: string | undefined
  const clearTimeout = () => {
    globalThis.clearTimeout(timeout)
    timeout = undefined
  }
  const snapshot = (reissue = false) => {
    try {
      beforeCapture()
      const value = capture()
      if (value === null) return null
      const serialized = JSON.stringify(value)
      if (!reissue && serialized === lastSnapshot) return null
      const captured = JSON.parse(serialized) as Snapshot
      lastSnapshot = serialized
      return captured
    } catch (error) {
      onError(error)
      return null
    }
  }
  const write = async (value: Snapshot, keepalive?: boolean) => {
    try {
      await save(value, keepalive)
    } catch (error) {
      lastSnapshot = undefined
      onError(error)
    }
  }
  const flush = () => {
    if (disposed) return saveChain
    clearTimeout()
    const value = snapshot()
    if (value === null) return saveChain
    const version = pageHideVersion
    normalSavesPending++
    saveChain = saveChain
      .then(() => {
        if (version === pageHideVersion) return write(value)
      })
      .finally(() => normalSavesPending--)
    return saveChain
  }
  return {
    schedule() {
      if (disposed) return
      clearTimeout()
      timeout = globalThis.setTimeout(() => void flush(), 400)
    },
    flush,
    flushOnPageHide() {
      if (disposed) return
      clearTimeout()
      const value = snapshot(normalSavesPending > 0)
      if (value === null) return
      // A pagehide reissue can race an in-flight save and the later write wins; losing the save entirely on unload is worse.
      pageHideVersion++
      const unloadSave = write(value, true)
      saveChain = Promise.all([saveChain, unloadSave]).then(() => undefined)
    },
    dispose() {
      void flush()
      disposed = true
    },
  }
}

export function repositoryLayoutRestoreController(
  save: () => void,
  settled: () => void = () => undefined,
) {
  const restore = createUserWinningRestore(true)
  let saveEnabled = false
  let applyingRestore = false
  let restoreApplyFailed = false
  const changed = () => {
    if (saveEnabled && !applyingRestore) {
      save()
    }
  }
  const apply = (change: () => void) => {
    applyingRestore = true
    try {
      change()
    } finally {
      applyingRestore = false
    }
  }

  return {
    get pending() {
      return restore.pending
    },
    get canSave() {
      return saveEnabled && !applyingRestore
    },
    changed,
    userAction() {
      if (!restore.pending) {
        return false
      }
      restore.userAction(() => undefined)
      saveEnabled = true
      settled()
      return true
    },
    restored(change: () => void) {
      return restore.restore(() => {
        saveEnabled = true
        try {
          apply(change)
        } catch (error) {
          saveEnabled = false
          restoreApplyFailed = true
          throw error
        }
        settled()
        changed()
      })
    },
    failed(change: () => void) {
      if (!restore.cancel() && !restoreApplyFailed) {
        return false
      }
      restoreApplyFailed = false
      try {
        apply(change)
      } finally {
        settled()
      }
      return true
    },
  }
}

export function listenForRepositoryLayoutPageHide(
  target: Pick<EventTarget, "addEventListener" | "removeEventListener">,
  flush: () => void,
) {
  target.addEventListener("pagehide", flush)
  return () => target.removeEventListener("pagehide", flush)
}

// Graph and working tree tabs are worth keeping for as long as their worktree exists.
function panelRevisions(panel: SerializedPanel) {
  const params = panel.params
  if (typeof params?.path !== "string") {
    return null
  }
  if (
    panel.contentComponent === "graph" ||
    panel.contentComponent === "working-tree"
  ) {
    return { path: params.path, revisions: [WORKTREE_REF] }
  }
  if (panel.contentComponent !== "diff") {
    return null
  }
  return {
    path: params.path,
    revisions: [params.baseRef, params.headRef].filter(
      (ref): ref is string =>
        typeof ref === "string" &&
        ref !== WORKTREE_REF &&
        ref !== EMPTY_TREE_REF,
    ),
  }
}

export async function unresolvablePanelIds(
  layout: SerializedDockview,
  resolveRevision: (path: string, revision: string) => Promise<unknown>,
) {
  const resolutions = await Promise.all(
    Object.entries(layout.panels).map(async ([id, panel]) => {
      const panelRevision = panelRevisions(panel as SerializedPanel)
      if (!panelRevision) {
        return null
      }
      const resolved = await Promise.all(
        panelRevision.revisions.map((revision) =>
          resolveRevision(panelRevision.path, revision)
            .then(() => true)
            .catch(() => false),
        ),
      )
      return resolved.every(Boolean) ? null : id
    }),
  )
  return resolutions.filter((id): id is string => id !== null)
}

export function restoreRepositoryLayout<Panel extends RestorablePanel>(
  container: RestorableContainer<Panel>,
  layout: SerializedDockview,
  invalidPanelIds: string[],
) {
  container.fromJSON(layout)
  invalidPanelIds.forEach((id) => {
    const panel = container.getPanel(id)
    if (panel) {
      container.removePanel(panel)
    }
  })
  if (!container.activePanel) {
    container.panels[0]?.api.setActive()
  }
  return container.panels.length > 0
}
