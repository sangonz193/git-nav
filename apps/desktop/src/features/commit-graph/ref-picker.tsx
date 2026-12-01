import { useQuery } from "@tanstack/react-query"
import { invoke } from "@/lib/ipc"
import { Search } from "lucide-react"
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react"

import type { Reference } from "../diff/reference-search"
import { refName, refRevision, type DisplayRef } from "./commit-graph"
import { LabelText } from "./commit-operation-menu"
import { CHIP_ICONS, type RefMenuComponents } from "./commit-operations"
import { rankCandidates, type PickerCandidate } from "./ref-picker-search"
import type { ChipMenuContext } from "./row-chips"

const PASSTHROUGH_KEYS = ["ArrowDown", "Enter", "Escape", "Tab"]

export function RefPicker({
  candidates,
  components: { Item },
  loading,
}: {
  candidates: PickerCandidate[]
  components: RefMenuComponents
  loading: boolean
}) {
  const [query, setQuery] = useState("")
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const { hits, more } = rankCandidates(candidates, query)

  useEffect(() => {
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
      <label className="flex items-center gap-2 border-b px-2 pt-1 pb-1.5 text-sm [&_svg]:size-4 [&_svg]:text-muted-foreground">
        <Search />
        <input
          aria-label="Search"
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onInputKeyDown}
          placeholder="Search"
          ref={input}
          value={query}
        />
      </label>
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
              <span className="flex min-w-0 flex-col">
                <LabelText label={hit.name} />
                {hit.disabled && (
                  <span className="max-w-80 truncate text-xs text-muted-foreground">
                    {hit.disabled}
                  </span>
                )}
              </span>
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

function useReferences(repoPath: string) {
  return useQuery({
    queryFn: () => invoke<Reference[]>("repository_references", { repoPath }),
    queryKey: ["repository-references", repoPath],
    retry: false,
  })
}

export function ComparePicker({
  components,
  menus,
  sha,
  target,
}: {
  components: RefMenuComponents
  menus: ChipMenuContext
  sha: string
  target: DisplayRef
}) {
  const references = useReferences(menus.repoPath)
  const own = refRevision(target)
  const defaultBranch = menus.repository?.defaultBranch
  const upstream = target.sync?.isGone ? null : target.sync?.upstream
  const stackParent =
    target.kind === "branch" ? menus.stackParent(refName(target), sha) : null
  const pinned = [
    stackParent && refRevision({ kind: "branch", label: stackParent }),
    defaultBranch,
    upstream && refRevision({ kind: "remote", label: upstream }),
  ].filter((revision): revision is string => Boolean(revision))
  const candidates = (references.data ?? [])
    .filter((reference) => reference.revision !== own)
    .map((reference) => {
      const pin = pinned.indexOf(reference.revision)
      return {
        hiddenUntilSearched: reference.kind !== "branch",
        key: reference.revision,
        kind: reference.kind,
        name: reference.name,
        onSelect: () => menus.openRefDiff(target, reference.revision),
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
