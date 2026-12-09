/**
 * Ask the command palette (mounted once, in Layout) to open. The /more page's
 * search box falls through to it, like the sidebar's Search row and Ctrl+K.
 * `query` opens it with that text already typed (SHELL-09).
 */
export const OPEN_PALETTE_EVENT = 'exsecai:open-palette';

export function openCommandPalette(query?: string): void {
  const init = query === undefined ? undefined : { detail: { query } };
  window.dispatchEvent(new CustomEvent(OPEN_PALETTE_EVENT, init));
}
