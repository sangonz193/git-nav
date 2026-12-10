import { createDispatcher, unavailable } from "./handlers"

export const invoke = createDispatcher({})
export function imageUrl(token: string) {
  return unavailable(`diff_image (${token})`)
}
