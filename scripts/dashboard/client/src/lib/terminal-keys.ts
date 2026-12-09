// Pure utilities for translating logical key labels into the raw byte
// sequences that xterm.js would normally emit. We mirror the VT/xterm
// wire format: plain ASCII for printable chars, ESC-prefixed CSI/SS3
// sequences for arrows / navigation / function keys, and the classic
// control-byte mapping (Ctrl-A = 0x01, ..., Ctrl-Z = 0x1a, etc.).

// Arrow keys: ESC [ A/B/C/D
export const ARROW_BYTES = {
  ArrowUp: '\x1b[A',
  ArrowDown: '\x1b[B',
  ArrowRight: '\x1b[C',
  ArrowLeft: '\x1b[D',
} as const;

// Navigation cluster. Home/End use CSI H / CSI F (xterm default).
// PgUp/PgDn use the classic tilde-terminated forms.
export const NAV_BYTES = {
  Home: '\x1b[H',
  End: '\x1b[F',
  PageUp: '\x1b[5~',
  PageDown: '\x1b[6~',
} as const;

// F1-F4 use SS3 (ESC O P..S). F5+ use the numbered CSI ~ forms.
// Note the historical gap: there is no code 16 or 22.
export const FKEY_BYTES = {
  F1: '\x1bOP',
  F2: '\x1bOQ',
  F3: '\x1bOR',
  F4: '\x1bOS',
  F5: '\x1b[15~',
  F6: '\x1b[17~',
  F7: '\x1b[18~',
  F8: '\x1b[19~',
  F9: '\x1b[20~',
  F10: '\x1b[21~',
  F11: '\x1b[23~',
  F12: '\x1b[24~',
} as const;

// Translate a character into its Ctrl-<char> byte.
// Letters: a-z / A-Z map to 0x01..0x1a.
// Documented punctuation variants: [ \ ] ^ _ (and @ / ? / space).
// Returns null for anything we don't have a stable mapping for.
export function buildCtrlByte(ch: string): string | null {
  if (!ch || ch.length !== 1) return null;
  const code = ch.charCodeAt(0);
  // A-Z -> 0x01..0x1a
  if (code >= 0x41 && code <= 0x5a) return String.fromCharCode(code - 0x40);
  // a-z -> 0x01..0x1a
  if (code >= 0x61 && code <= 0x7a) return String.fromCharCode(code - 0x60);
  switch (ch) {
    case '@': return '\x00'; // Ctrl-@ -> NUL
    case '[': return '\x1b'; // Ctrl-[ -> ESC
    case '\\': return '\x1c'; // Ctrl-\ -> FS
    case ']': return '\x1d'; // Ctrl-] -> GS
    case '^': return '\x1e'; // Ctrl-^ -> RS
    case '_': return '\x1f'; // Ctrl-_ -> US
    case '?': return '\x7f'; // Ctrl-? -> DEL
    case ' ': return '\x00'; // Ctrl-Space -> NUL
    default: return null;
  }
}

// Alt-<ch> is emitted by xterm as ESC followed by the raw char.
export function altSequence(ch: string): string {
  return '\x1b' + ch;
}

export interface KeyRequest {
  key: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

// Small dispatcher. Callers pass a logical key name (matching our button
// labels) and the current modifier state; we return the bytes to send
// on the wire, or null if the combination has no supported encoding.
export function sequenceFor(req: KeyRequest): string | null {
  const { key, ctrl, alt, shift } = req;

  // Named special keys first. Modifiers are ignored for arrows / nav in v1
  // (the CSI modifier-encoding escape is terminal-specific and flaky).
  if (key === 'Escape') return '\x1b';
  if (key === 'Tab') return shift ? '\x1b[Z' : '\t';
  if (key === 'Enter') return '\r';
  if (key === 'Backspace') return '\x7f';
  if (key in ARROW_BYTES) return ARROW_BYTES[key as keyof typeof ARROW_BYTES];
  if (key in NAV_BYTES) return NAV_BYTES[key as keyof typeof NAV_BYTES];
  if (key in FKEY_BYTES) return FKEY_BYTES[key as keyof typeof FKEY_BYTES];

  // Single-char printable keys.
  if (key.length === 1) {
    if (ctrl) {
      const b = buildCtrlByte(key);
      if (b === null) return null;
      // Alt+Ctrl+ch -> ESC then ctrl byte
      return alt ? '\x1b' + b : b;
    }
    if (alt) return altSequence(key);
    // shift is already baked into the character the caller supplied
    return key;
  }

  return null;
}
