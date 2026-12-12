import { sha1 } from "@noble/hashes/legacy.js"
import {
  bytesToHex,
  concatBytes,
  hexToBytes,
  utf8ToBytes,
} from "@noble/hashes/utils.js"

type ObjectKind = "blob" | "tree" | "commit" | "tag"

export type Identity = {
  name: string
  email: string
  timestamp: number
  timezone: string
}

export type TreeEntry = {
  name: string
  mode: "100644" | "100755" | "120000" | "40000" | "160000"
  oid: string
}

export function compareBytes(left: Uint8Array, right: Uint8Array) {
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    if (left[index] !== right[index]) return left[index] - right[index]
  }
  return left.length - right.length
}

export function gitObject(type: ObjectKind, content: Uint8Array | string) {
  const bytes = typeof content === "string" ? utf8ToBytes(content) : content
  const header = utf8ToBytes(`${type} ${bytes.length}\0`)
  const oid = bytesToHex(sha1.create().update(header).update(bytes).digest())
  return { type, bytes, oid }
}

export function treeObject(entries: TreeEntry[]) {
  const ordered = entries
    .map((entry) => ({
      ...entry,
      key: utf8ToBytes(entry.mode === "40000" ? `${entry.name}/` : entry.name),
    }))
    .sort((a, b) => compareBytes(a.key, b.key))
  return gitObject(
    "tree",
    concatBytes(
      ...ordered.map(({ mode, name, oid }) =>
        concatBytes(utf8ToBytes(`${mode} ${name}\0`), hexToBytes(oid)),
      ),
    ),
  )
}

function identity({ name, email, timestamp, timezone }: Identity) {
  return `${name} <${email}> ${timestamp} ${timezone}`
}

export function commitObject({
  tree,
  parents,
  author,
  committer,
  message,
}: {
  tree: string
  parents: string[]
  author: Identity
  committer: Identity
  message: string
}) {
  return gitObject(
    "commit",
    [
      `tree ${tree}`,
      ...parents.map((parent) => `parent ${parent}`),
      `author ${identity(author)}`,
      `committer ${identity(committer)}`,
      "",
      message,
    ].join("\n"),
  )
}

export function tagObject(
  name: string,
  commit: string,
  tagger: Identity,
  message: string,
) {
  return gitObject(
    "tag",
    `object ${commit}\ntype commit\ntag ${name}\ntagger ${identity(tagger)}\n\n${message}`,
  )
}
