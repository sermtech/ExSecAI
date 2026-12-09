/**
 * What makes a drawing "changed": its live elements and their versions, and
 * nothing else. Excalidraw's onChange also fires for a scroll, a selection, a
 * cursor move and its own first render, which is how a blank, untouched
 * drawing came to show "Untitled *" (CODE-22). The Draw panel compares this
 * against the scene it loaded or last saved. Order-insensitive; deleted
 * elements count as absent.
 */
interface ElementLike { id?: unknown; version?: unknown; isDeleted?: unknown }

export function sceneSignature(elements: readonly unknown[] | undefined): string {
  return (elements ?? [])
    .map((e) => e as ElementLike)
    .filter((e) => !e.isDeleted)
    .map((e) => `${String(e.id)}:${String(e.version)}`)
    .sort()
    .join('|');
}
