import type { DemoHandlers } from "./handlers"
import type { DiffStatFile } from "@workspace/app/lib/generated/DiffStatFile"
import type { FileDiff } from "@workspace/app/lib/generated/FileDiff"
import type { Comparison } from "@workspace/app/lib/generated/Comparison"
import { IMAGE_PREVIEW_LIMIT } from "@workspace/app/features/diff/diff-panel-state"
import {
  EMPTY_TREE_REF,
  INDEX_REF,
  WORKTREE_REF,
} from "@workspace/app/lib/repository-constants"
import {
  decodeText,
  differences,
  trackedFiles,
  untrackedFiles,
} from "./changes"
import { commonAncestor, resolve } from "./history"
import { treeObject } from "./objects"
import { refName, worktreeAt, type Files, type Repository } from "./repository"

const emptyTree = treeObject([]).oid
const empty = new Map() as Files
const fatalDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
const imageTypes = new Map(
  Object.entries({
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    bmp: "image/bmp",
    ico: "image/x-icon",
    avif: "image/avif",
    svg: "image/svg+xml",
  }),
)
const images = new Map<string, { mime: string; bytes: Uint8Array }>()

export function imageUrl(token: string) {
  const image = images.get(token)
  if (!image) throw new Error("Unknown image.")
  let binary = ""
  for (let index = 0; index < image.bytes.length; index += 8192) {
    binary += String.fromCharCode(...image.bytes.subarray(index, index + 8192))
  }
  return `data:${image.mime};base64,${btoa(binary)}`
}

function binaryContent(
  path: string,
  oid: string,
  bytes: Uint8Array,
  regularFile: boolean,
) {
  const size = bytes.length
  const mime = imageTypes.get(path.split(".").at(-1)?.toLowerCase() ?? "")
  if (!mime || !regularFile || size > IMAGE_PREVIEW_LIMIT) {
    return { size, imageToken: null, width: null, height: null }
  }

  const imageToken = `${oid}:${mime}`
  images.set(imageToken, { mime, bytes })
  const view = new DataView(bytes.buffer, bytes.byteOffset, size)
  const png = size >= 24 && view.getUint32(0) === 0x89504e47
  const gif = size >= 10 && decodeText.decode(bytes.subarray(0, 3)) === "GIF"
  return {
    size,
    imageToken,
    width:
      png ? view.getUint32(16)
      : gif ? view.getUint16(6, true)
      : null,
    height:
      png ? view.getUint32(20)
      : gif ? view.getUint16(8, true)
      : null,
  }
}

export function diffHandlers(repo: Repository) {
  function commitFiles(sha: string) {
    return sha === emptyTree ? empty : repo.commits.get(sha)!.files
  }

  return {
    compare_refs: ({
      repoPath,
      baseRef,
      headRef,
      mergeBase,
      ignoreWhitespace,
    }) => {
      const worktree = worktreeAt(repo, repoPath)
      const isWorktree = headRef === WORKTREE_REF
      let missing = headRef
      let headSha = headRef
      let baseSha = emptyTree
      try {
        if (!isWorktree) headSha = resolve(repo, repoPath, headRef)
        missing = baseRef
        if (baseRef !== EMPTY_TREE_REF)
          baseSha = resolve(repo, repoPath, baseRef)
      } catch (error) {
        if (
          /^[^\n~^:]+$/.test(missing) &&
          !missing.includes("@{") &&
          missing !== "@" &&
          missing !== "HEAD" &&
          !(
            /^[a-f\d]{4,40}$/i.test(missing) &&
            [...repo.objects.keys()].some((oid) =>
              oid.startsWith(missing.toLowerCase()),
            )
          )
        )
          return { missingRef: missing }
        throw error
      }
      if (mergeBase && baseRef !== EMPTY_TREE_REF) {
        const fork = commonAncestor(
          repo,
          baseSha,
          isWorktree ? resolve(repo, repoPath, "HEAD") : headSha,
        )
        if (!fork)
          throw new Error(
            `Could not find a merge base for ${refName(baseRef)} and ${isWorktree ? "HEAD" : refName(headRef)}.`,
          )
        baseSha = fork
      }
      const tracked =
        worktree.conflicts?.size ?
          new Set([...worktree.index.keys(), ...worktree.conflicts.keys()])
        : worktree.index
      const right =
        isWorktree ?
          trackedFiles(tracked, worktree.files)
        : commitFiles(headSha)
      const files = differences(repo, commitFiles(baseSha), right, {
        ignoreWhitespace,
        worktreeIndex: isWorktree ? worktree.index : undefined,
      })
      if (isWorktree)
        files.push(...untrackedFiles(repo, tracked, worktree.files))
      return { baseSha, headSha, files } satisfies Comparison
    },
    merge_base: ({ repoPath, left, right }) => {
      const sha = commonAncestor(
        repo,
        resolve(repo, repoPath, left),
        resolve(repo, repoPath, right),
      )
      if (!sha) throw new Error("These refs share no common history.")
      return sha
    },
    diff_stat: ({ repoPath, base, head }) => {
      const headSha = resolve(repo, repoPath, head)
      const baseSha =
        base === EMPTY_TREE_REF ? emptyTree : resolve(repo, repoPath, base)
      return differences(repo, commitFiles(baseSha), commitFiles(headSha)).map(
        (file) =>
          ({
            path: (file.newPath ?? file.oldPath)!,
            oldPath: file.status === "renamed" ? file.oldPath : null,
            status: file.status[0].toUpperCase(),
            additions: file.isBinary ? null : file.additions,
            deletions: file.isBinary ? null : file.deletions,
          }) satisfies DiffStatFile,
      )
    },
    diff_file: ({
      repoPath,
      baseSha,
      headSha,
      oldPath = null,
      newPath = null,
      isBinary,
    }) => {
      const worktree = worktreeAt(repo, repoPath)
      if (oldPath === null && newPath === null)
        throw new Error("No file path was provided.")

      function read(revision: string, path: string | null) {
        if (path === null) return null
        const files =
          revision === INDEX_REF ? worktree.index
          : revision === WORKTREE_REF ? worktree.files
          : revision === emptyTree ? empty
          : commitFiles(resolve(repo, repoPath, revision))
        const entry = files.get(path)
        if (!entry) throw new Error(`Could not read ${path} at ${revision}.`)
        return { ...entry, bytes: repo.objects.get(entry.oid)!.bytes, path }
      }

      const old = read(baseSha, oldPath)
      const next = read(headSha, newPath)
      let binary =
        isBinary ||
        (headSha === WORKTREE_REF &&
          next !== null &&
          (next.mode === "120000" || next.bytes.length > 32 * 1024 * 1024))
      let oldContent = null
      let newContent = null
      if (!binary) {
        try {
          oldContent = old && fatalDecoder.decode(old.bytes)
          newContent = next && fatalDecoder.decode(next.bytes)
        } catch {
          binary = true
        }
      }
      return {
        oldFileName: oldPath,
        newFileName: newPath,
        isBinary: binary,
        oldContent: binary ? null : oldContent,
        newContent: binary ? null : newContent,
        oldBinary:
          binary && old ?
            binaryContent(
              old.path,
              old.oid,
              old.bytes,
              baseSha !== WORKTREE_REF || old.mode !== "120000",
            )
          : null,
        newBinary:
          binary && next ?
            binaryContent(
              next.path,
              next.oid,
              next.bytes,
              headSha !== WORKTREE_REF || next.mode !== "120000",
            )
          : null,
      } satisfies FileDiff
    },
  } satisfies DemoHandlers
}
