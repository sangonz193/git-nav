import { readFile } from "node:fs/promises"
import path from "path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import {
  defineConfig,
  normalizePath,
  transformWithOxc,
  type Plugin,
} from "vite"

function splashScripts(mode: string) {
  const head = normalizePath(path.resolve(__dirname, "src/splash.ts"))
  const body = normalizePath(path.resolve(__dirname, "src/splash-titlebar.ts"))

  async function compile(file: string) {
    const { code } = await transformWithOxc(
      await readFile(file, "utf8"),
      file,
      {
        sourceType: "script",
        sourcemap: false,
        define: { __SPLASH_DEMO__: JSON.stringify(mode === "demo") },
      },
    )
    return code
  }

  return {
    name: "git-nav:splash-scripts",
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

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  build: { outDir: mode === "demo" ? "dist-demo" : "dist" },
  plugins: [react(), tailwindcss(), splashScripts(mode)],
  server: {
    host: mode !== "demo",
    proxy:
      mode === "demo" ? undefined : (
        {
          // Lets the dev server stand in for `git-nav serve`, so a browser on another device gets
          // hot reloading and the API from a single origin.
          "/api": {
            target: process.env.GIT_NAV_SERVER ?? "http://127.0.0.1:4300",
            changeOrigin: true,
          },
        }
      ),
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
}))
