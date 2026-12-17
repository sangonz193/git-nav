import { gitObject, tagObject } from "./objects"
import { createRepository, isoDate } from "./repository"

const badge =
  "iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAH0lEQVR4nGPQK4ihCmIYNWjUoFGDRg0aNWjUoIE3CADeFDKf78crZQAAAABJRU5ErkJggg=="
const newBadge =
  "iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAH0lEQVR4nGOQCeihCmIYNWjUoFGDRg0aNWjUoIE3CADipC4f3Cq86wAAAABJRU5ErkJggg=="

const startTimestamp = 1_741_017_600
const eventSpacing = 3601
const lastFoundationCommit = 81
const finalEvent = 95

export const fixedSeedAnchor = startTimestamp + finalEvent * eventSpacing

export function seedRepository(
  anchor: number,
  foundationSpacing = eventSpacing,
) {
  const repo = createRepository("/demo/fieldnotes")
  let event = 0
  let timestamp = anchor
  const authors = ["Maya Chen", "Noah Silva", "Ari Patel"]
  function person() {
    const original = startTimestamp + event * eventSpacing
    const name = authors[original % authors.length]
    event++
    const earlierIntervals = Math.max(lastFoundationCommit - event, 0)
    timestamp =
      anchor -
      (finalEvent - event) * eventSpacing -
      earlierIntervals * (foundationSpacing - eventSpacing)
    return {
      name,
      email: `${name.replace(" ", ".").toLowerCase()}@fieldnotes.example`,
      timestamp,
      timezone: (original + eventSpacing) % 2 ? "-0400" : "+0530",
    }
  }
  function file(content: string | Uint8Array) {
    return {
      mode: "100644" as const,
      oid: repo.store(gitObject("blob", content)),
    }
  }
  function png(encoded: string) {
    return file(
      Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0)),
    )
  }
  function commit(
    message: string,
    parents: string[],
    edits: Record<string, string | ReturnType<typeof file>>,
  ) {
    const files = new Map(repo.commits.get(parents[0])?.files)
    for (const [path, content] of Object.entries(edits)) {
      files.set(path, typeof content === "string" ? file(content) : content)
    }
    const author = person()
    const data = {
      message: `${message}\n`,
      parents,
      author,
      committer: author,
      files,
    }
    return repo.storeCommit(data)
  }
  function checkout(path: string, branch: string) {
    const head = `refs/heads/${branch}`
    const index = new Map(repo.commits.get(repo.refs.get(head)!)!.files)
    const worktree = { path, head, index, files: new Map(index) }
    repo.worktrees.set(path, worktree)
    return worktree
  }

  let main = commit("Initialize Fieldnotes", [], {
    "README.md":
      "# Fieldnotes\n\nPlan trail walks and record sightings offline.\n",
    "assets/badge.png": png(badge),
    "docs/guide.md": "# Trail guide\n\nBring water and a paper map.\n",
    "src/units.ts": 'export const distanceUnit = "km"\n',
    "src/preferences.ts": 'export const theme = "system"\n',
  })
  for (const area of [
    "trails",
    "sightings",
    "journal",
    "maps",
    "waypoints",
    "weather",
    "offline",
    "sharing",
    "exports",
    "search",
  ]) {
    for (const step of [
      "Define the data model for",
      "Add sample records for",
      "Validate imported",
      "Record timestamps for",
      "Sort recent",
      "Show summaries for",
      "Cache recent",
      "Document",
    ]) {
      main = commit(`${step} ${area}`, [main], {
        [`docs/${area}.md`]: `# ${area}\n\n${step} ${area}.\n`,
      })
    }
    if (area === "journal") repo.refs.set("refs/tags/v0.4.0", main)
  }

  const contained = main
  const mobile = commit("Add a compact trail view", [main], {
    "src/compact.ts": "export const maxDetails = 3\n",
  })
  const units = commit("Use miles on US trail maps", [main], {
    "src/units.ts": 'export const distanceUnit = "mi"\n',
  })
  const exports = commit("Start GPX exports", [main], {
    "src/gpx.ts": "export const gpxVersion = 1\n",
  })
  const gpx = "export const gpxVersion = 1.1\n"
  const gpxTip = commit("Support GPX 1.1 tracks", [exports], {
    "src/gpx.ts": gpx,
  })
  main = commit("Show distances in meters", [main], {
    "src/units.ts": 'export const distanceUnit = "m"\n',
  })
  main = commit("Merge compact trail view", [main, mobile], {
    "src/compact.ts": "export const maxDetails = 3\n",
  })
  const compactMerge = main
  main = commit("Export tracks as GPX", [main], { "src/gpx.ts": gpx })
  const published = main
  main = commit(
    "Document GPX export\n\nInclude attribution and track timestamps.",
    [main],
    {
      "docs/exports.md":
        "# Export tracks\n\nSelect a trail to export a GPX file.\n",
    },
  )
  const photos = commit("Add photo attribution", [published], {
    "src/photos.ts": "export const requireAttribution = true\n",
  })
  const originPhotos = commit("Document photo credits", [published], {
    "docs/photos.md": "# Photo credits\n",
  })

  for (const [branch, oid] of Object.entries({
    main,
    "ui/compact": mobile,
    "feature/gpx": gpxTip,
    "release/spring": contained,
    "feature/us-units": units,
    "feature/photos": photos,
  })) {
    repo.refs.set(`refs/heads/${branch}`, oid)
  }
  const host = "github.com"
  const repository = "git-nav-demo-fixtures/fieldnotes"
  const source = `https://${host}/${repository}`
  repo.remotes.set("origin", `${source}.git`)
  repo.pullRequests.push(
    {
      branch: "feature/photos",
      remote: "origin",
      host,
      repository,
      number: 42,
      state: "draft",
      title: "Add photo attribution",
      url: `${source}/pull/42`,
      headSha: photos,
      mergeCommitSha: null,
    },
    {
      branch: "ui/compact",
      remote: "origin",
      host,
      repository,
      number: 38,
      state: "merged",
      title: "Add a compact trail view",
      url: `${source}/pull/38`,
      headSha: mobile,
      mergeCommitSha: compactMerge,
    },
  )
  repo.refs.set("refs/remotes/origin/main", published)
  repo.refs.set("refs/remotes/origin/HEAD", "refs/remotes/origin/main")
  repo.refs.set("refs/remotes/origin/feature/photos", published)
  repo.refs.set("refs/remotes/origin/team/photo-credits", originPhotos)
  repo.refs.set("refs/remotes/origin/feature/gpx", exports)
  for (const branch of ["main", "feature/photos", "feature/gpx"]) {
    repo.upstreams.set(branch, `refs/remotes/origin/${branch}`)
  }
  const tagger = person()
  const message = "Fieldnotes 0.8.0\n\nAdds offline search and GPX exports.\n"
  const tag = repo.store(tagObject("v0.8.0", published, tagger, message))
  repo.tags.set(tag, { target: published, tagger, message })
  repo.refs.set("refs/tags/v0.8.0", tag)

  const stashIndex = commit("index on main", [published], {})
  const stash = commit(
    "On main: Try a higher contrast theme",
    [published, stashIndex],
    {
      "src/preferences.ts": 'export const theme = "contrast"\n',
    },
  )
  repo.refs.set("refs/stash", stash)
  repo.stashes.push({
    sha: stash,
    branch: "main",
    base: published,
    name: "stash@{0}",
    date: isoDate(repo.commits.get(stash)!.author),
    message: "Try a higher contrast theme",
  })

  const current = checkout(repo.path, "main")
  for (const files of [current.index, current.files]) {
    files.set("docs/trail-guide.md", files.get("docs/guide.md")!)
    files.delete("docs/guide.md")
    files.set(
      "README.md",
      file(
        "# Fieldnotes\n\nPlan trail walks, record sightings, and share GPX tracks.\n",
      ),
    )
  }
  current.files.set("assets/badge.png", png(newBadge))
  current.files.set("notes.md", file("Try the river loop after rain.\n"))
  const photoWorktree = checkout("/demo/fieldnotes-photos", "feature/photos")
  photoWorktree.files.set(
    "src/photos.ts",
    file("export const requireAttribution = false\n"),
  )
  checkout("/demo/fieldnotes-spring", "release/spring")
  const remoteNext = commit("Include trail names in GPX tracks", [gpxTip], {
    "src/gpx.ts":
      "export const gpxVersion = 1.1\nexport const includeTrailName = true\n",
  })
  repo.unfetchedCommits.add(remoteNext)
  repo.remoteRefs.set(
    "origin",
    new Map([
      ["refs/heads/main", published],
      ["refs/heads/feature/photos", published],
      ["refs/heads/team/photo-credits", originPhotos],
      ["refs/heads/feature/gpx", exports],
      ["refs/heads/team/gpx-notes", remoteNext],
    ]),
  )
  repo.clock = timestamp
  return repo
}
