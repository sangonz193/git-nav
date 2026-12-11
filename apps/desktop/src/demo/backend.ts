import { createDispatcher, unavailable } from "./handlers"
import { graphHandlers } from "./graph"
import { historyHandlers } from "./history"
import { repository } from "./seed"

export const invoke = createDispatcher({
  ...graphHandlers(repository),
  ...historyHandlers(repository),
})

export function imageUrl(token: string) {
  return unavailable(`diff_image (${token})`)
}
