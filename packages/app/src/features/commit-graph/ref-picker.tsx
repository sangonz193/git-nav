import type { ConflictPrediction } from "@workspace/ipc/generated/ConflictPrediction"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@workspace/shadcn/components/input-group"
import { Search } from "lucide-react"
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react"

import { refName, refRevision } from "./commit-graph"
import { LabelText } from "./commit-operation-menu"
import {
  branchOperationById,
  CHIP_ICONS,
  predictConflicts,
  predictedFailure,
  predictionKey,
  predictsFailure,
  type OperationRequest,
  type PredictionRequest,
  type RefMenuComponents,
} from "./commit-operations"
import { useInMenuSheet } from "./menu-sheet-context"
import { blockedReason } from "./ref-picker-branches"
import { rankCandidates, type PickerCandidate } from "./ref-picker-search"
import type { ChipMenuContext } from "./row-chips"
import { useRepositoryReferences } from "./use-repository-references"

const PASSTHROUGH_KEYS = ["ArrowDown", "Enter", "Escape", "Tab"]

export function RefPicker({
  candidates,
  components: { Item },
  loading,
  onShow,
}: {
  candidates: PickerCandidate[]
  components: RefMenuComponents
  loading: boolean
  onShow?: (keys: string) => void
}) {
  const [query, setQuery] = useState("")
  // Stacking a branch hint leaves room for a conflict prediction without resizing the sheet.
  const stacked = useInMenuSheet()
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const { hits, more } = rankCandidates(candidates, query)
  const shownKeys = hits.map((hit) => hit.key).join("\n")
  useLayoutEffect(() => {
    onShow?.(shownKeys)
  }, [onShow, shownKeys])

  useEffect(() => {
    // On a touch screen the focus would raise the keyboard over the list before anyone asked to search.
    if (window.matchMedia("(pointer: coarse)").matches) return
    // The menu focuses a submenu as it opens, after its children mount, so the field takes the focus a frame later.
    const frame = requestAnimationFrame(() => input.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [])

  function onInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "Enter") {
      event.preventDefault()
      const firstItem = list.current?.querySelector<HTMLElement>(
        "[role=menuitem]:not([data-disabled]), button:not(:disabled)",
      )
      if (event.key === "ArrowDown") {
        firstItem?.focus()
      } else {
        firstItem?.click()
      }
    }
    // The menu would read typed letters as a jump to a matching item and arrows as leaving the submenu.
    if (!PASSTHROUGH_KEYS.includes(event.key)) {
      event.stopPropagation()
    }
  }

  useEffect(() => {
    const content = input.current?.closest<HTMLElement>(
      "[data-radix-menu-content]",
    )
    if (!content) return

    function redirectTyping(event: KeyboardEvent) {
      if (
        event.target === input.current ||
        event.key === " " ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      )
        return
      if (event.key.length !== 1 && event.key !== "Backspace") return
      event.preventDefault()
      event.stopPropagation()
      setQuery((current) =>
        event.key === "Backspace" ? current.slice(0, -1) : current + event.key,
      )
      input.current?.focus()
    }

    content.addEventListener("keydown", redirectTyping, true)
    return () => content.removeEventListener("keydown", redirectTyping, true)
  }, [])

  return (
    <div className="flex min-w-64 flex-col">
      <InputGroup>
        <InputGroupInput
          aria-label="Search"
          autoCapitalize="none"
          autoCorrect="off"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onInputKeyDown}
          placeholder="Search"
          ref={input}
          spellCheck={false}
          value={query}
        />
        <InputGroupAddon>
          <Search />
        </InputGroupAddon>
      </InputGroup>
      <div className="flex flex-col pt-1" ref={list}>
        {hits.map((hit) => {
          const Icon = CHIP_ICONS[hit.kind]
          return (
            <Item
              disabled={Boolean(hit.disabled)}
              key={hit.key}
              onSelect={hit.onSelect}
            >
              <Icon />
              <span className="flex min-w-0 flex-1 flex-col">
                <LabelText label={hit.name} />
                {(hit.disabled || (stacked && hit.hint)) && (
                  <span className="max-w-80 truncate text-xs text-muted-foreground">
                    {hit.disabled || hit.hint}
                  </span>
                )}
              </span>
              {!stacked && hit.hint && !hit.disabled && (
                <span className="ml-auto shrink-0 pl-3 text-xs text-muted-foreground">
                  {hit.hint}
                </span>
              )}
            </Item>
          )
        })}
        {hits.length === 0 && (
          <span className="px-2 py-1.5 text-sm text-muted-foreground">
            {loading ? "Loading…" : "No matches"}
          </span>
        )}
        {more > 0 && (
          <span className="px-2 py-1 text-xs text-muted-foreground">
            {`${more} more, keep typing to narrow down`}
          </span>
        )}
      </div>
    </div>
  )
}

export function ComparePicker({
  branch,
  components,
  exclude,
  menus,
  onPick,
  sha,
  upstream,
}: {
  branch: string | null
  components: RefMenuComponents
  exclude: string | null
  menus: ChipMenuContext
  onPick: (revision: string) => void
  sha: string
  upstream: string | null
}) {
  const references = useRepositoryReferences(menus.repoPath)
  const stackParent = branch ? menus.stackParent(branch, sha) : null
  const pinned = [
    stackParent && refRevision({ kind: "branch", label: stackParent }),
    menus.repository?.defaultBranch,
    upstream && refRevision({ kind: "remote", label: upstream }),
  ].filter((revision): revision is string => Boolean(revision))
  const candidates = (references.data ?? [])
    .filter((reference) => reference.revision !== exclude)
    .map((reference) => {
      const pin = pinned.indexOf(reference.revision)
      return {
        hiddenUntilSearched: reference.kind !== "branch",
        key: reference.revision,
        kind: reference.kind,
        name: reference.name,
        onSelect: () => onPick(reference.revision),
        pinned: pin === -1 ? undefined : pin,
      }
    })
  return (
    <RefPicker
      candidates={candidates}
      components={components}
      loading={references.isPending}
    />
  )
}

const queuedPredictions = new Set<() => void>()
const runningPredictions = new Map<string, Promise<ConflictPrediction>>()

function runPickerPredictions() {
  for (const start of queuedPredictions) {
    if (runningPredictions.size >= 2) break
    queuedPredictions.delete(start)
    start()
  }
}

export function BranchPicker({
  components,
  menus,
  request,
  stackParent,
}: {
  components: RefMenuComponents
  menus: ChipMenuContext
  request: OperationRequest
  stackParent: string | null
}) {
  const references = useRepositoryReferences(menus.repoPath)
  const operation = branchOperationById(request.id)
  const [predictions, setPredictions] = useState(
    () => new Map<string, ConflictPrediction>(),
  )
  const [shownKeys, setShownKeys] = useState("")
  const predictable = new Map<
    string,
    { prediction: PredictionRequest; key: string }
  >()
  const own = isOwnBranch(request)
  const defaultBranch = menus.repository?.defaultBranch?.replace(
    /^refs\/(heads\/|remotes\/[^/]+\/)/,
    "",
  )
  const pinned = [menus.repository?.currentBranch, stackParent, defaultBranch]
  const candidates = (references.data ?? [])
    .filter(
      (reference) => reference.kind === "branch" && reference.name !== own,
    )
    .map((reference) => {
      const worktree = menus.worktrees.find(
        (candidate) => candidate.branch === reference.name,
      )
      const pin = pinned.indexOf(reference.name)
      const into = {
        branch: reference.name,
        worktreePath: worktree?.path ?? null,
      }
      const blocked = blockedReason(
        request.id,
        request.target,
        reference.name,
        reference.sha,
        worktree,
      )
      const prediction =
        !blocked &&
        predictsFailure(request.id) &&
        operation.needs?.({ ...request, into }, {}, reference.sha).prediction
      const entry = prediction && {
        prediction,
        key: predictionKey(menus.repoPath, prediction),
      }
      if (entry) {
        predictable.set(reference.revision, entry)
      }
      return {
        disabled:
          blocked ??
          predictedFailure(
            request.id,
            request.target,
            reference.name,
            entry ? predictions.get(entry.key) : undefined,
          ),
        hint:
          worktree?.isCurrent ? "here"
          : worktree ? `in ${worktree.name}`
          : "not checked out",
        key: reference.revision,
        kind: reference.kind,
        name: reference.name,
        onSelect: () =>
          window.setTimeout(() => menus.setRequest({ ...request, into })),
        pinned: pin === -1 ? undefined : pin,
      }
    })
  const wanted = shownKeys
    .split("\n")
    .flatMap((key) => predictable.get(key) ?? [])
  const requestPredictions = useEffectEvent(() => {
    const starts: (() => void)[] = []
    for (const { key, prediction } of wanted) {
      if (predictions.has(key)) continue
      const start = () => {
        let running = runningPredictions.get(key)
        if (!running) {
          running = predictConflicts(menus.repoPath, prediction).finally(() => {
            runningPredictions.delete(key)
            runPickerPredictions()
          })
          runningPredictions.set(key, running)
        }
        void running
          .then((result) =>
            setPredictions((current) => new Map(current).set(key, result)),
          )
          .catch(() => undefined)
      }
      if (runningPredictions.has(key)) {
        start()
      } else {
        starts.push(start)
        queuedPredictions.add(start)
      }
    }
    runPickerPredictions()
    return () => {
      for (const start of starts) queuedPredictions.delete(start)
    }
  })
  const wantedKeys = wanted.map((entry) => entry.key).join("\n")

  useLayoutEffect(() => {
    return requestPredictions()
  }, [wantedKeys])

  return (
    <RefPicker
      candidates={candidates}
      components={components}
      loading={references.isPending}
      onShow={setShownKeys}
    />
  )
}

function isOwnBranch({ target }: OperationRequest) {
  return target.kind === "branch" ? refName(target.ref) : null
}
