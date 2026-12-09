/**
 * Turning a spoken transcript into something safe to type at a shell prompt.
 *
 * RE-EXPORT ONLY, as of the system-paste work. The rule itself moved to
 * `scripts/core/terminal-dictation.js` because the SERVER needs the identical
 * one: `lib/system-paste.js` puts a dictated transcript on the Windows
 * clipboard and may press Ctrl+V into whatever window has focus, which can be
 * this very terminal. Two copies of a sanitiser can differ on exactly one
 * utterance while agreeing on every case anyone wrote a test for, and here that
 * utterance is the one that runs a command -- the same trade `endword.ts`
 * makes, and for a sharper reason.
 *
 * See that file for why CR/LF become a space rather than being deleted, and why
 * the remaining C0 controls and DEL are dropped outright.
 */
export { toTerminalInput, TERMINAL_CONTROL_KEYS } from '../../../../core/terminal-dictation.js';
export type { TerminalControlKey } from '../../../../core/terminal-dictation.js';
