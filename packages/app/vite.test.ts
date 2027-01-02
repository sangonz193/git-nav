import { expect, test } from "bun:test"
import { resolve } from "node:path"
import { createServer, normalizePath } from "vite"
import { appConfig } from "./vite"

const demoBackend = "virtual:git-nav/demo-backend"
const entry = resolve(import.meta.dir, "src/lib/appearance.ts")

test("resolves the demo backend to the configured entry", async () => {
  const server = await createServer({
    ...appConfig({ demoBackend: entry }),
    cacheDir: "node_modules/.vite-test",
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
  })
  try {
    const resolved =
      await server.environments.client.pluginContainer.resolveId(demoBackend)
    expect(resolved?.id).toBe(normalizePath(entry))
  } finally {
    await server.close()
  }
})

test("provides an undefined default export when no demo backend is configured", async () => {
  const server = await createServer({
    ...appConfig(),
    cacheDir: "node_modules/.vite-test",
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
  })
  try {
    const backend = await server.ssrLoadModule(demoBackend)
    expect(Object.keys(backend)).toEqual(["default"])
    expect(backend.default).toBeUndefined()
  } finally {
    await server.close()
  }
})
