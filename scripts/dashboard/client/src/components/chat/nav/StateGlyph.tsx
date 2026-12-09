import { Asterisk, Pi, SquareTerminal } from 'lucide-react';
import type { Harness } from './types';
import type { AttentionCounts } from './nav-model';
import { harnessName } from './nav-model';

/** A state that needs you (nav-model#isAttention). */
export type AttentionState = keyof AttentionCounts;

const STATE_NAME: Record<AttentionState, string> = { unread: 'Unread', running: 'Running', error: 'Error' };

/**
 * The navigator's ONE glyph per attention state (docs/plans/2026-11-06-chat-nav-findability.md):
 * each has its own SHAPE so it is found without reading, and its word is the accessible
 * name and the tooltip (C3). Unread is a dot in the TEXT colour -- brightness, never a
 * hue, so a project's colour band can never read as "unread". Running is an open ring
 * (blue), error a triangle (red). `spin` turns the ring: at most ONE per view (C2), the
 * jump strip's; rows never spin.
 */
export function StateGlyph({ state, spin = false }: { state: AttentionState; spin?: boolean }) {
  const name = STATE_NAME[state];
  if (state === 'unread') {
    return <span role="img" aria-label={name} title={name} className="inline-block w-2 h-2 rounded-full bg-fg shrink-0" />;
  }
  if (state === 'running') {
    return (
      <span role="img" aria-label={name} title={name} className="grid place-items-center shrink-0 text-info">
        <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true" className={spin ? 'motion-safe:animate-spin' : undefined}>
          <circle cx="6" cy="6" r="4.4" fill="none" stroke="currentColor" strokeOpacity="0.3" strokeWidth="2" />
          <path d="M6 1.6a4.4 4.4 0 0 1 4.4 4.4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </span>
    );
  }
  return (
    <span role="img" aria-label={name} title={name} className="grid place-items-center shrink-0 text-err">
      <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
        <path d="M6 1 11.2 10.4H.8z" fill="currentColor" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" />
        <path d="M6 4.4v2.7" stroke="var(--bg-secondary)" strokeWidth="1.4" strokeLinecap="round" />
        <circle cx="6" cy="8.7" r="0.8" fill="var(--bg-secondary)" />
      </svg>
    </span>
  );
}

const HARNESS_ICON = { pi: Pi, 'claude-code': Asterisk, terminal: SquareTerminal } as const;

/** A chat's voice number ("agent anita chat 2"; nav-model#voiceChatNumbers), on its row and tab. */
export function VoiceNumberBadge({ number }: { number: number }) {
  const name = `Voice: chat ${number}`;
  return (
    <span role="img" aria-label={name} title={name} className="shrink-0 rounded-sm px-1 font-mono tabular-nums text-micro text-fg-muted bg-surface-2">
      {number}
    </span>
  );
}

/** Which harness runs a chat, as a small muted glyph named in words (chat UX F keeps it on every row). */
export function HarnessGlyph({ harness }: { harness: Harness }) {
  const Icon = HARNESS_ICON[harness];
  const name = harnessName(harness);
  return (
    <span role="img" aria-label={name} title={name} className="grid place-items-center shrink-0 text-fg-muted">
      <Icon aria-hidden="true" className="w-3 h-3" strokeWidth={2.25} />
    </span>
  );
}
