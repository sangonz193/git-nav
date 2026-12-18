import { cp, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises"
import { basename, join, resolve } from "node:path"

const [artifactsDirectory, releaseDirectory, tag] = Bun.argv.slice(2)

if (!artifactsDirectory || !releaseDirectory || !tag) {
  throw new Error(
    "Usage: bun scripts/create-update-release.ts <artifacts-directory> <release-directory> <tag>",
  )
}

const platformTargets = {
  "darwin-arm64": "darwin-aarch64",
  "darwin-x64": "darwin-x86_64",
  "linux-arm64": "linux-aarch64",
  "linux-x64": "linux-x86_64",
  "win32-arm64": "windows-aarch64",
  "win32-x64": "windows-x86_64",
}

await mkdir(releaseDirectory, { recursive: true })

const platforms: Record<string, { signature: string; url: string }> = {}
for (const [platform, target] of Object.entries(platformTargets)) {
  const bundleDirectory = resolve(artifactsDirectory, `installer-${platform}`)
  const files = await bundledFiles(bundleDirectory)
  const updaterArtifacts = updaterArtifactsFor(platform, target, files)

  for (const [updaterTarget, updaterArtifact] of updaterArtifacts) {
    const signature = `${updaterArtifact}.sig`
    if (!files.includes(signature)) {
      throw new Error(`Missing updater signature for ${updaterTarget}.`)
    }

    const releaseName = assetName(`${platform}-${basename(updaterArtifact)}`)
    await cp(
      join(bundleDirectory, updaterArtifact),
      join(releaseDirectory, releaseName),
    )
    platforms[updaterTarget] = {
      signature: (
        await readFile(join(bundleDirectory, signature), "utf8")
      ).trim(),
      url: `https://github.com/sangonz193/git-nav/releases/download/${tag}/${releaseName}`,
    }
  }

  for (const file of files.filter(
    (file) =>
      !updaterArtifacts.some(([, artifact]) => artifact === file) &&
      isInstaller(file),
  )) {
    await cp(
      join(bundleDirectory, file),
      join(releaseDirectory, assetName(`${platform}-${basename(file)}`)),
    )
  }
}

await writeFile(
  join(releaseDirectory, "latest.json"),
  `${JSON.stringify(
    {
      version: tag.replace(/^v/, ""),
      pub_date: new Date().toISOString(),
      platforms,
    },
    null,
    2,
  )}\n`,
)

// GitHub rewrites anything outside this set when it takes an asset, so a name that survives the
// upload unchanged is the only one the manifest can point at.
function assetName(name: string) {
  return name.replace(/[^A-Za-z0-9._-]/g, ".")
}

// Each bundle type writes its outputs one level down. Deeper files are bundler scratch, such as
// the linuxdeploy AppImages Tauri copies into appimage/tools.
async function bundledFiles(directory: string, depth = 0) {
  const files: string[] = []
  for (const entry of await readdir(directory)) {
    const path = join(directory, entry)
    if ((await stat(path)).isDirectory()) {
      if (depth > 0) continue
      for (const nested of await bundledFiles(path, depth + 1))
        files.push(join(entry, nested))
    } else {
      files.push(entry)
    }
  }
  return files
}

function updaterArtifactsFor(
  platform: string,
  target: string,
  files: string[],
) {
  if (platform.startsWith("linux-")) {
    return [
      [target, only(files, (file) => file.endsWith(".AppImage"), platform)],
      [`${target}-deb`, only(files, (file) => file.endsWith(".deb"), platform)],
      [`${target}-rpm`, only(files, (file) => file.endsWith(".rpm"), platform)],
    ]
  }

  return [[target, updaterArtifactFor(platform, files)]]
}

function updaterArtifactFor(platform: string, files: string[]) {
  if (platform.startsWith("darwin-"))
    return only(files, (file) => file.endsWith(".app.tar.gz"), platform)
  return only(files, (file) => file.endsWith(".exe"), platform)
}

function isInstaller(file: string) {
  return /\.(dmg|deb|rpm|AppImage|exe)$/.test(file)
}

function only(
  files: string[],
  matches: (file: string) => boolean,
  platform: string,
) {
  const matching = files.filter(matches)
  if (matching.length !== 1) {
    throw new Error(
      `Expected one updater artifact for ${platform}, found ${matching.length}.`,
    )
  }
  return matching[0]
}
