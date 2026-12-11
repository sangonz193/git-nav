import { createDispatcher, unavailable } from "./handlers"
import { graphHandlers } from "./graph"
import { repository } from "./seed"

export const invoke = createDispatcher({
  ...graphHandlers(repository),
})

export function imageUrl(token: string) {
  return unavailable(`diff_image (${token})`)
}
