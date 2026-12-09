/**
 * A bounded record of the values an editor emitted.
 *
 * WHY THIS EXISTS. A controlled editor is handed its own text back through a
 * prop. When the render round trip is slower than the user's typing -- which
 * it is on a large markdown file, measured at 100-300ms per keystroke before
 * this was addressed -- the value that finally arrives is one the editor
 * emitted SEVERAL keystrokes ago. The editor cannot tell that stale echo from
 * a genuine external change, so it replaces the whole document, which drags
 * the caret to the end and discards everything typed during the window.
 *
 * The editor knows something the prop does not: what it itself produced. Any
 * value recorded here was authored here and must never be applied as if it
 * came from outside. Anything absent is genuinely external and is applied.
 *
 * WHY A FINGERPRINT AND NOT THE TEXT. Keeping whole revisions costs the
 * document size times the history depth -- 30 revisions of a 110 KB file is
 * 3.3 MB nobody can see, and bounding that by bytes silently shortens the
 * history exactly when the document is large, which is precisely when the
 * race happens. A burst of 30 keystrokes then evicts an entry that is still
 * in flight and the jump comes back. Measured: with a 2 MB byte cap the
 * 110 KB case kept only ~18 revisions and phase 4A of
 * test/manual/markdown-caret-repro.mjs still saw a jump.
 *
 * The trade: two different texts of the same length whose hashes collide
 * would make one external update be ignored. At 32 bits over a 500-entry
 * history that is around one in ten million per update, and the consequence
 * is a missed refresh, never lost user text. The document itself is never
 * reconstructed from a fingerprint.
 */
export interface EchoLog {
  /** Record a value this editor just emitted. */
  remember(value: string): void;
  /** True when this editor authored the value, however long ago. */
  authored(value: string): boolean;
  /** Forget everything. Called once an external value has been applied. */
  reset(): void;
}

interface EchoLogOptions {
  /** How many past revisions to keep. Cheap: each is one number. */
  maxEntries?: number;
}

/** djb2. Chosen for speed over a 110 KB string on every keystroke. */
function fingerprint(value: string): string {
  let h = 5381;
  for (let i = 0; i < value.length; i++) h = ((h << 5) + h + value.charCodeAt(i)) | 0;
  return value.length + ':' + (h >>> 0).toString(36);
}

export function createEchoLog({ maxEntries = 500 }: EchoLogOptions = {}): EchoLog {
  let entries: string[] = [];

  return {
    remember(value) {
      entries.push(fingerprint(value));
      if (entries.length > maxEntries) entries = entries.slice(-maxEntries);
    },
    authored(value) {
      return entries.includes(fingerprint(value));
    },
    reset() {
      entries = [];
    },
  };
}
