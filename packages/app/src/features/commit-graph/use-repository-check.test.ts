import { expect, test } from "bun:test"

import { reloadIfChanged } from "./use-repository-check"

function readings(before: Promise<string | null>) {
  const shown = { current: before as Promise<string | null> | null }
  let reloads = 0
  const check = (now: string) =>
    reloadIfChanged(
      shown,
      () => Promise.resolve(now),
      () => reloads++,
    ).then(() => reloads)
  return { check, shown }
}

test("reloads when the fingerprint differs or could not be read before", async () => {
  expect(await readings(Promise.resolve("a")).check("a")).toBe(0)
  expect(await readings(Promise.resolve("a")).check("b")).toBe(1)
  expect(await readings(Promise.resolve(null)).check("a")).toBe(1)
})

test("notices a change that lands while the contents load", async () => {
  const loading = Promise.withResolvers<string | null>()
  const { check } = readings(loading.promise)
  const reloads = check("b")
  loading.resolve("a")
  expect(await reloads).toBe(1)
})

test("leaves it to a reload that started meanwhile", async () => {
  const { check, shown } = readings(Promise.resolve("a"))
  const reloads = check("b")
  shown.current = Promise.resolve("b")
  expect(await reloads).toBe(0)
})
