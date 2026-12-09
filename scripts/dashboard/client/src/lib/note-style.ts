/**
 * A sticky note's colour and width, from its free-form config (`color`, `width`).
 *
 * ABSENCE IS TODAY'S LOOK: no `color` is the yellow tint and no `width` is the narrow
 * 230px note, so a note saved before these keys existed renders exactly as it did. An
 * unknown value falls back the same way -- nothing reads a note at run time, so a bad
 * value is a cosmetic slip, not a fault worth refusing a save over.
 *
 * Class strings are literals (not built from the key) so Tailwind can see them. Colours
 * come from the theme tokens, which is what makes each one read in light and dark.
 */

export const NOTE_COLORS = ['yellow', 'blue', 'green', 'pink', 'purple', 'gray'] as const;
export type NoteColor = (typeof NOTE_COLORS)[number];

export const NOTE_WIDTHS = ['narrow', 'normal', 'wide'] as const;
export type NoteWidth = (typeof NOTE_WIDTHS)[number];

export const DEFAULT_NOTE_COLOR: NoteColor = 'yellow';
export const DEFAULT_NOTE_WIDTH: NoteWidth = 'narrow';

/** Border + background of the note card. Yellow is byte-for-byte the pre-colour look. */
const COLOR_CLASS: Record<NoteColor, string> = {
  yellow: 'border-[var(--border-hover)] bg-[var(--status-warning)]/5',
  blue: 'border-[var(--status-info)]/50 bg-[var(--status-info)]/10',
  green: 'border-[var(--status-success)]/50 bg-[var(--status-success)]/10',
  pink: 'border-[var(--flow-upstream)]/60 bg-[var(--flow-upstream)]/10',
  purple: 'border-[var(--flow-gate)]/50 bg-[var(--flow-gate)]/10',
  gray: 'border-[var(--status-neutral)]/50 bg-[var(--status-neutral)]/10',
};

/** The swatch dot in the inspector: a solid fill of the same token. */
export const NOTE_SWATCH_CLASS: Record<NoteColor, string> = {
  yellow: 'bg-[var(--status-warning)]',
  blue: 'bg-[var(--status-info)]',
  green: 'bg-[var(--status-success)]',
  pink: 'bg-[var(--flow-upstream)]',
  purple: 'bg-[var(--flow-gate)]',
  gray: 'bg-[var(--status-neutral)]',
};

const WIDTH_CLASS: Record<NoteWidth, string> = {
  narrow: 'max-w-[230px]',
  normal: 'w-[320px]',
  wide: 'w-[460px]',
};

const isColor = (v: unknown): v is NoteColor => (NOTE_COLORS as readonly unknown[]).includes(v);
const isWidth = (v: unknown): v is NoteWidth => (NOTE_WIDTHS as readonly unknown[]).includes(v);

export const noteColorOf = (config: Record<string, unknown> | undefined): NoteColor =>
  isColor(config?.['color']) ? config['color'] : DEFAULT_NOTE_COLOR;

export const noteWidthOf = (config: Record<string, unknown> | undefined): NoteWidth =>
  isWidth(config?.['width']) ? config['width'] : DEFAULT_NOTE_WIDTH;

/** The note card's outer classes. */
export function noteCardClass(config: Record<string, unknown> | undefined): string {
  return `${WIDTH_CLASS[noteWidthOf(config)]} rounded-[10px] border border-dashed ${COLOR_CLASS[noteColorOf(config)]} px-3 py-2`;
}
