import { queryOptions } from "@tanstack/react-query"

import { UNREACHABLE } from "@/lib/ipc"

export type Session = { authenticated: boolean; pairing: boolean }

export const WRONG_CODE =
  "That code is wrong or has expired. Create a new one on the computer running Git Nav."

async function request(path: string, init?: RequestInit) {
  try {
    return await fetch(path, init)
  } catch {
    throw new Error(UNREACHABLE)
  }
}

export const sessionQuery = queryOptions({
  queryKey: ["session"],
  queryFn: async () => {
    const response = await request("/api/session")
    if (!response.ok) {
      throw new Error(`Could not check the sign-in (${response.status}).`)
    }
    return response.json() as Promise<Session>
  },
  // The app reports an unreachable server itself, so it should not wait behind retries.
  retry: false,
})

export async function pairDevice(code: string) {
  const response = await request("/api/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  })
  if (response.status === 401) throw new Error(WRONG_CODE)
  if (!response.ok) throw new Error(`Could not sign in (${response.status}).`)
}
