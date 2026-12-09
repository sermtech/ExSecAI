// @vitest-environment jsdom
/**
 * The spoken-cue line editor -- the owner's alternative TTS lines per stage.
 *
 * Its own component beside VoiceRosterEditor for the same reason that one is:
 * the 2000-line panel needs a great deal of scaffolding to render, and these
 * rules are worth testing directly.
 *
 * Every refusal here is one the SERVER also makes (cueLineError in
 * scripts/core/voice-cue-lint.js -- the SAME function, imported, not mirrored).
 * Unlike the end-phrase list, EMPTY IS LEGAL: cues are optional and fall back
 * to the beep.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import VoiceCueEditor from './VoiceCueEditor';
import type { CueManifest } from '../../lib/voiceCues';

const EMPTY_CUES = {
  sent: [], sentFallback: [], switched: [], captured: [], cancelled: [], replyFinished: [],
  typed: [], ran: [], stopped: [], terminalSwitched: [], terminalShown: [],
};

function renderEditor(overrides: Partial<React.ComponentProps<typeof VoiceCueEditor>> = {}) {
  const onChange = vi.fn();
  render(
    <VoiceCueEditor
      cues={EMPTY_CUES}
      manifest={null}
      onChange={onChange}
      wakePhrases={['hey jarvis', 'jarvis']}
      {...overrides}
    />,
  );
  return { onChange };
}

afterEach(cleanup);

/** Stages are folded by default; open one by its exact label. */
function expandStage(label: string) {
  fireEvent.click(screen.getByRole('button', { name: label }));
}

describe('what each stage says about itself', () => {
  it('labels every stage with WHEN it plays', () => {
    renderEditor();
    expect(screen.getByText(/after a turn is delivered/i)).toBeTruthy();
    expect(screen.getByText(/a turn was dropped/i)).toBeTruthy();
    expect(screen.getByText(/answer end/i)).toBeTruthy();
  });

  it('gives the FALLBACK send its own stage, and urges {agent} in its line', () => {
    // The stage exists in the same build as the policy that raises it -- an
    // unreachable control is this codebase's most-repeated defect. And the
    // wording matters more here than anywhere else in this editor: with
    // "fall back to current chat" on, a misheard phrase DELIVERS rather than
    // cancelling, and a fallback line without {agent} cannot say where the
    // turn went. There is no undo, so the cue is the only signal.
    renderEditor();
    expandStage('Sent without an address');
    expect(screen.getByText(/Sent without an address/i)).toBeTruthy();
    expect(screen.getByLabelText(/add a sentFallback cue line/i)).toBeTruthy();
    expect(screen.getByText(/you will not hear where it went/i)).toBeTruthy();
  });

  it('says a line is picked at RANDOM and that {agent} is the one placeholder', () => {
    // Without this the point of writing several lines is invisible.
    renderEditor();
    expect(screen.getByText(/random/i)).toBeTruthy();
    // getAllByText, not getByText: the fallback stage's own hint names the
    // placeholder too, and a single-match query would fail on the second one.
    expect(screen.getAllByText(/\{agent\}/).length).toBeGreaterThan(0);
  });
});

describe('adding a line', () => {
  it('adds a trimmed line to the stage list', () => {
    const { onChange } = renderEditor();
    expandStage('Sent');
    fireEvent.change(screen.getByLabelText(/add a sent cue line/i), {
      target: { value: '  On its way to {agent}.  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: /add sent cue line/i }));
    expect(onChange).toHaveBeenCalledWith('sent', ['On its way to {agent}.']);
  });

  it('refuses an unknown placeholder and says why', () => {
    const { onChange } = renderEditor();
    expandStage('Sent');
    fireEvent.change(screen.getByLabelText(/add a sent cue line/i), {
      target: { value: 'Sent to {agnt}.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /add sent cue line/i }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText(/unknown placeholder/i)).toBeTruthy();
  });

  it('refuses the wake phrase -- the app would wake itself', () => {
    const { onChange } = renderEditor();
    expandStage('Sent');
    fireEvent.change(screen.getByLabelText(/add a sent cue line/i), {
      target: { value: 'Hey Jarvis has it.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /add sent cue line/i }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText(/wake/i)).toBeTruthy();
  });

  it('accepts a bare "hey" -- an ordinary word, not the wake phrase', () => {
    const { onChange } = renderEditor();
    expandStage('Sent');
    fireEvent.change(screen.getByLabelText(/add a sent cue line/i), {
      target: { value: 'Hey, it is on its way.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /add sent cue line/i }));
    expect(onChange).toHaveBeenCalledWith('sent', ['Hey, it is on its way.']);
  });

  it('does nothing on an empty draft', () => {
    const { onChange } = renderEditor();
    expandStage('Sent');
    fireEvent.click(screen.getByRole('button', { name: /add sent cue line/i }));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('removing a line', () => {
  it('allows removing the LAST line -- empty is legal, unlike end phrases', () => {
    // Cues are optional; a stage with no lines falls back to the beep. The
    // "may not become empty" rule belongs to endpoint.phrases only.
    const { onChange } = renderEditor({
      cues: { ...EMPTY_CUES, sent: ['Sent.'] },
    });
    expandStage('Sent');
    fireEvent.click(screen.getByRole('button', { name: /remove sent cue line "Sent\."/i }));
    expect(onChange).toHaveBeenCalledWith('sent', []);
  });
});

describe('whether the lines are actually rendered', () => {
  const MANIFEST: CueManifest = {
    engineVersion: 'kokoro-1',
    stages: { sent: { '*': ['sent-0-aaa.wav', 'sent-1-bbb.wav'] } },
  };

  it('shows the rendered file count for a stage with audio on disk', () => {
    renderEditor({
      cues: { ...EMPTY_CUES, sent: ['Sent.', 'Gone.'] },
      manifest: MANIFEST,
    });
    expandStage('Sent');
    expect(screen.getByText(/2 audio file/i)).toBeTruthy();
  });

  it('surfaces the manifest note -- the only trace of a failed or disabled render', () => {
    // A user who typed three lines and got silence must be able to see why.
    renderEditor({
      cues: { ...EMPTY_CUES, sent: ['Sent.'] },
      manifest: {
        engineVersion: 'kokoro-1',
        stages: {},
        note: 'TTS output is disabled; cues fall back to the beep',
      },
    });
    expect(screen.getByText(/TTS output is disabled/i)).toBeTruthy();
  });

  it('says agent lines are rendered per agent on first use, not "when settings are saved"', () => {
    // {agent} lines are rendered lazily (2026-10-08); "not rendered yet ... when
    // settings are saved" would be false for them.
    renderEditor({
      cues: { ...EMPTY_CUES, sent: ['Sent to {agent}.'] },
      manifest: { engineVersion: 'kokoro-1', stages: {} },
    });
    expandStage('Sent');
    expect(screen.getByText(/rendered per agent on first use/i)).toBeTruthy();
    expect(screen.queryByText(/not rendered yet/i)).toBeNull();
  });

  it('says "not rendered yet" for configured lines with no audio and no note', () => {
    renderEditor({
      cues: { ...EMPTY_CUES, sent: ['Sent.'] },
      manifest: { engineVersion: 'kokoro-1', stages: {} },
    });
    expandStage('Sent');
    expect(screen.getByText(/not rendered yet/i)).toBeTruthy();
  });
});

describe('folding the stages', () => {
  it('starts every stage collapsed, with the label as its exact name', () => {
    renderEditor();
    for (const label of ['Sent', 'Sent without an address', 'Reply finished']) {
      expect(screen.getByRole('button', { name: label }).getAttribute('aria-expanded')).toBe('false');
    }
    expect(screen.queryByLabelText('Add a sent cue line')).toBeNull();
    expect(screen.getAllByRole('button', { expanded: false })).toHaveLength(11);
  });

  it('expands on click and may hold several stages open at once', () => {
    renderEditor();
    expandStage('Sent');
    expandStage('Reply finished');
    expect(screen.getByRole('button', { name: 'Sent' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByLabelText('Add a sent cue line')).toBeTruthy();
    expect(screen.getByLabelText('Add a replyFinished cue line')).toBeTruthy();
    expandStage('Sent');
    expect(screen.queryByLabelText('Add a sent cue line')).toBeNull();
  });

  it('shows a count per stage: lines, line, or beep', () => {
    renderEditor({ cues: { ...EMPTY_CUES, sent: ['A {agent}.', 'B {agent}.'], cancelled: ['Dropped.'] } });
    const count = (label: string) => screen.getByRole('button', { name: label }).textContent;
    expect(count('Sent')).toContain('2 lines');
    expect(count('Cancelled')).toContain('1 line');
    expect(count('Cancelled')).not.toContain('1 lines');
    expect(count('Captured')).toContain('beep');
  });

  it('keeps the {agent} warning visible while collapsed', () => {
    renderEditor({ cues: { ...EMPTY_CUES, sent: ['Sent.'] } });
    expect(screen.getByRole('button', { name: 'Sent' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText(/cannot tell you where the turn went/i)).toBeTruthy();
  });
});
