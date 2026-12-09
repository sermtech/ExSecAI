/** The navigator's chip look, shared with the Agents page's filter chips (one definition). */
export const CHIP_BASE = "touch-compact coarse:min-h-11 relative before:absolute before:content-[''] before:-inset-px text-cap rounded-full border px-2.5 h-7 inline-flex items-center gap-1.5 whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]";
export const chipClass = (on: boolean) => `${CHIP_BASE} ${on ? 'bg-surface-2 border-line-strong text-fg' : 'border-line text-fg-2 hover:bg-surface-2'}`;
