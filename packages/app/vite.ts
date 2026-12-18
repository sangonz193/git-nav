import { readFile } from "node:fs/promises"
import path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import {
  normalizePath,
  transformWithOxc,
  type Plugin,
  type UserConfig,
} from "vite"

const root = import.meta.dirname

function splashScripts() {
  let demo = false
  const head = normalizePath(path.resolve(root, "src/splash.ts"))
  const body = normalizePath(path.resolve(root, "src/splash-titlebar.ts"))

  async function compile(file: string) {
    const { code } = await transformWithOxc(
      await readFile(file, "utf8"),
      file,
      {
        sourceType: "script",
        sourcemap: false,
        define: { __SPLASH_DEMO__: JSON.stringify(demo) },
      },
    )
    return code
  }

  return {
    name: "git-nav:splash-scripts",
    configResolved(config) {
      demo = config.mode === "demo"
    },
    buildStart() {
      this.addWatchFile(head)
      this.addWatchFile(body)
    },
    transformIndexHtml: {
      order: "post",
      async handler() {
        const [bootstrap, titlebar] = await Promise.all([
          compile(head),
          compile(body),
        ])
        return [
          {
            tag: "meta",
            attrs: { charset: "UTF-8" },
            injectTo: "head-prepend",
          },
          { tag: "script", children: bootstrap, injectTo: "head-prepend" },
          { tag: "script", children: titlebar, injectTo: "body-prepend" },
        ]
      },
    },
    hotUpdate({ file }) {
      if (
        this.environment.name !== "client" ||
        (file !== head && file !== body)
      )
        return
      this.environment.hot.send({ type: "full-reload", path: "*" })
      return []
    },
  } satisfies Plugin
}

const demoBackendId = "virtual:git-nav/demo-backend"

function demoBackend(entry: string | undefined) {
  return {
    name: "git-nav:demo-backend",
    resolveId(id) {
      // Builds without a demo backend still resolve its import, which they never execute.
      if (id === demoBackendId) return entry ?? `\0${demoBackendId}`
    },
    load(id) {
      if (id === `\0${demoBackendId}`) return "export default undefined"
    },
  } satisfies Plugin
}

export function appConfig({
  demoBackend: entry,
}: { demoBackend?: string } = {}) {
  return {
    root,
    mode: entry === undefined ? undefined : "demo",
    plugins: [react(), tailwindcss(), splashScripts(), demoBackend(entry)],
    resolve: {
      alias: {
        "@": path.resolve(root, "src"),
      },
    },
  } satisfies UserConfig
}
