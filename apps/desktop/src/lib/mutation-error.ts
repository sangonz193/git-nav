type MutationOutcome = { error: unknown; submittedAt: number }

export function latestMutationError(...mutations: MutationOutcome[]) {
  const latest = mutations.reduce((current, mutation) =>
    mutation.submittedAt > current.submittedAt ? mutation : current,
  )
  return latest.error == null ? null : String(latest.error)
}
