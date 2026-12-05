export function projectInitial(name: string) {
  return (name.match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toLocaleUpperCase()
}

export function projectHue(id: string) {
  let hash = 2166136261
  for (const character of id) {
    hash = Math.imul(hash ^ character.codePointAt(0)!, 16777619)
  }
  return (hash >>> 0) % 360
}
