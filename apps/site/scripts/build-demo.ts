import { $, file, write } from "bun"
import { posix } from "node:path"

const entry = "/demo"
const base = `${entry}/`
await $`bun run --cwd ../desktop build:demo --base ${base} --outDir ../site/public/demo --emptyOutDir`

const manifestFile = file("public/demo/manifest.webmanifest")
const manifest = await manifestFile.json()
manifest.id = entry
manifest.start_url = `${entry}?installed`
manifest.scope = entry
for (const icon of manifest.icons) {
  icon.src = posix.join(base, icon.src)
}
await write(manifestFile, JSON.stringify(manifest))
