import type { NameKind } from "./commit-operations"

export type PickerCandidate = {
  disabled?: string | null
  // Remote branches and tags would bury the local branches, so unless pinned they only show once searched for.
  hiddenUntilSearched?: boolean
  hint?: string
  key: string
  kind: NameKind
  name: string
  onSelect: () => void
  // The likely picks, in the order they are offered before anything is typed and ahead of equal matches after.
  pinned?: number
}

export const PICKER_LIMIT = 8

function matchRank(name: string, needle: string) {
  const haystack = name.toLowerCase()
  if (haystack === needle) {
    return 0
  }
  if (haystack.startsWith(needle)) {
    return 1
  }
  if (
    haystack
      .split(/[/\-_.]/)
      .some((segment, index) => index > 0 && segment.startsWith(needle))
  ) {
    return 2
  }
  return haystack.includes(needle) ? 3 : null
}

// Candidates arrive newest first, so the original order is what breaks ties.
export function rankCandidates(
  candidates: PickerCandidate[],
  query: string,
  limit = PICKER_LIMIT,
) {
  const needle = query.trim().toLowerCase()
  const pinnedOrder = (candidate: PickerCandidate) =>
    candidate.pinned ?? Number.POSITIVE_INFINITY
  const ranked = candidates
    .map((candidate, order) => ({
      candidate,
      order,
      rank:
        needle ? matchRank(candidate.name, needle)
        : candidate.hiddenUntilSearched && candidate.pinned === undefined ? null
        : 0,
    }))
    .filter((entry) => entry.rank !== null)
    .sort(
      (left, right) =>
        left.rank! - right.rank! ||
        pinnedOrder(left.candidate) - pinnedOrder(right.candidate) ||
        left.order - right.order,
    )
  return {
    hits: ranked.slice(0, limit).map(({ candidate }) => candidate),
    more: Math.max(0, ranked.length - limit),
  }
}
