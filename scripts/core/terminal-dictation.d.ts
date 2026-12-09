/**
 * Types for `terminal-dictation.js`, hand-written for the same reason
 * `endword.d.ts` is: the client imports the ONE sanitiser without widening
 * `allowJs` across the client tsconfig (which would pull every core module into
 * the client's type graph).
 */
export declare function toTerminalInput(raw: string): string;

/**
 * The named door beside the sanitiser: control sequences deliverable only as
 * an explicit enumerated key, never as characters inside dictated text.
 */
export declare const TERMINAL_CONTROL_KEYS: Readonly<{
  enter: '\r';
  'ctrl-c': '\x03';
}>;

/** A key name accepted by the terminal input path. */
export type TerminalControlKey = keyof typeof TERMINAL_CONTROL_KEYS;
