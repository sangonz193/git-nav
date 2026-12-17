import type { DemoBackend } from "@workspace/ipc/commands"
import { createDemoBackend, imageUrl } from "./backend"
import { seedRepository } from "./seed"

const hour = 60 * 60
const loadedAt = Math.floor(Date.now() / 1000)
const repository = seedRepository(loadedAt - 3 * hour, 12 * hour)
repository.clock = loadedAt
repository.wallClock = () => Math.floor(Date.now() / 1000)

export default {
  invoke: createDemoBackend(repository),
  imageUrl,
} satisfies DemoBackend
