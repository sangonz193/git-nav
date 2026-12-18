import { copyFile, mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { $ } from "bun"

const desktopRoot = resolve(import.meta.dir, "..")
const source = join(desktopRoot, "../../packages/app/public/app-icon.svg")
const wrapper = join(import.meta.dir, "app-icon-macos.svg")
const icons = join(desktopRoot, "src-tauri/icons")
const staging = await mkdtemp(join(tmpdir(), "git-nav-icons-"))

try {
  const desktopOutput = join(staging, "desktop")
  const macOutput = join(staging, "macos")

  await $`bun run tauri icon ${source} --output ${desktopOutput}`.cwd(
    desktopRoot,
  )
  await $`bun run tauri icon ${wrapper} --output ${macOutput}`.cwd(desktopRoot)

  await mkdir(icons, { recursive: true })
  for (const entry of await readdir(desktopOutput, { withFileTypes: true })) {
    if (entry.isFile() && entry.name !== "icon.icns") {
      await copyFile(join(desktopOutput, entry.name), join(icons, entry.name))
    }
  }
  await copyFile(join(macOutput, "icon.icns"), join(icons, "icon.icns"))
} finally {
  await rm(staging, { recursive: true, force: true })
}
