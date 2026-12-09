// @vitest-environment jsdom
/**
 * BUILD-32 (calm redesign UI test, 2026-10-27): the council transcript showed raw
 * markdown (`**bold**`, `*italic*`) as text. Seats answer in markdown, so every view
 * renders it through the shared `MarkdownView` (components/markdown owns markdown).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

import { DeliberationBody } from './CouncilModes';
import type { CouncilMessage, CouncilMode, CouncilSeat } from '../../lib/types';

afterEach(cleanup);

const SEAT = { id: 's1', label: 'Creative', persona: 'p', backend: null, model: null, tools: 'none' } as unknown as CouncilSeat;
const MSG: CouncilMessage = { id: 'm1', speaker: 's1', label: 'Creative', round: 1, content: 'A **bold** claim and *one* caveat.', ts: '' };

const renderMode = (mode: CouncilMode, streaming: Record<string, string> = {}, speakingId: string | null = null) => render(
  <DeliberationBody mode={mode} messages={[MSG]} streaming={streaming} speakingId={speakingId} panel={[SEAT]} colors={{ s1: 'var(--text-secondary)' }} currentRound={1} />,
);

describe('council messages render their markdown', () => {
  for (const mode of ['transcript', 'focus', 'threaded', 'columns', 'timeline', 'briefing', 'split'] as CouncilMode[]) {
    it(`${mode}: **bold** is bold, never literal asterisks`, () => {
      const { container } = renderMode(mode);
      expect(container.querySelector('strong')?.textContent).toBe('bold');
      expect(container.textContent).not.toContain('**');
    });
  }

  it('a reply still being written renders as markdown too', () => {
    const { container } = render(
      <DeliberationBody mode="transcript" messages={[]} streaming={{ s1: 'Half **way**' }} speakingId="s1" panel={[SEAT]} colors={{}} currentRound={1} />,
    );
    expect(container.querySelector('strong')?.textContent).toBe('way');
  });
});
