// Source identity for dedupe: the same image must never occupy two rail
// slots, however it arrives (selection auto-load + plugin.run firing on
// window open, right-click again, drag-drop of an already-added file...).

export interface SourceIdentity {
  itemId?: string
  name: string
  /** File size in bytes when known (local files). */
  size?: number
  /** File lastModified when known (local files). */
  modified?: number
  /** Origin URL/path for web or dropped-path images. */
  origin?: string
}

export function sourceIdentityKey(id: SourceIdentity): string {
  if (id.itemId) return 'item:' + id.itemId
  if (id.origin) return 'origin:' + id.origin
  if (id.size != null) return `file:${id.name}:${id.size}:${id.modified ?? ''}`
  return 'name:' + id.name
}

/** Insert into list unless an entry with the same identity exists.
 * Returns the stored entry and whether it was newly added. */
export function upsertSource<T extends { identity: string }>(
  list: T[], candidate: T,
): { source: T; added: boolean } {
  const existing = list.find(s => s.identity === candidate.identity)
  if (existing) return { source: existing, added: false }
  list.push(candidate)
  return { source: list[list.length - 1], added: true }
}
