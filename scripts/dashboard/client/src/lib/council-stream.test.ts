import { describe, it, expect } from 'vitest';
import { initialLiveState, reduceCouncil } from './council-stream';
import type { CouncilStreamEvent, CouncilMessage } from './types/council';

const msg = (id: string, speaker: string, round: number, content: string): CouncilMessage =>
  ({ id, speaker, label: speaker, round, content, ts: 't' });

function fold(events: CouncilStreamEvent[]) {
  return events.reduce(reduceCouncil, initialLiveState());
}

describe('council-stream reducer', () => {
  it('starts idle with empty buffers', () => {
    const s = initialLiveState();
    expect(s.status).toBe('idle');
    expect(s.messages).toEqual([]);
    expect(s.streaming).toEqual({});
    expect(s.speakingId).toBeNull();
  });

  it('council_start -> deliberating; round_start sets the round', () => {
    const s = fold([
      { type: 'council_start', data: { id: 'c', workflow: 'full', rounds: 3 } },
      { type: 'round_start', data: { round: 2 } },
    ]);
    expect(s.status).toBe('deliberating');
    expect(s.currentRound).toBe(2);
  });

  it('speaker_start sets speakingId and clears that speaker partial', () => {
    const s = fold([
      { type: 'speaker_start', data: { speaker: 's1', label: 'One', round: 1 } },
    ]);
    expect(s.speakingId).toBe('s1');
    expect(s.streaming.s1).toBe('');
  });

  it('token accumulates the in-flight partial per speaker', () => {
    const s = fold([
      { type: 'speaker_start', data: { speaker: 's1', label: 'One', round: 1 } },
      { type: 'token', data: { speaker: 's1', delta: 'Half' } },
      { type: 'token', data: { speaker: 's1', delta: '-size' } },
    ]);
    expect(s.streaming.s1).toBe('Half-size');
    expect(s.speakingId).toBe('s1');
  });

  it('message finalizes the turn: pushes the message, clears the partial, drops speakingId', () => {
    const s = fold([
      { type: 'speaker_start', data: { speaker: 's1', label: 'One', round: 1 } },
      { type: 'token', data: { speaker: 's1', delta: 'hi' } },
      { type: 'message', data: { message: msg('m1', 's1', 1, 'hi there') } },
    ]);
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0].content).toBe('hi there');
    expect(s.streaming.s1).toBeUndefined();
    expect(s.speakingId).toBeNull();
  });

  it('dedupes messages by id (replay overlap is safe)', () => {
    const s = fold([
      { type: 'message', data: { message: msg('m1', 's1', 1, 'a') } },
      { type: 'message', data: { message: msg('m1', 's1', 1, 'a') } },
      { type: 'message', data: { message: msg('m2', 's2', 1, 'b') } },
    ]);
    expect(s.messages.map(m => m.id)).toEqual(['m1', 'm2']);
  });

  it('replay seeds finalized messages and marks deliberating when running', () => {
    const s = fold([
      { type: 'replay', data: { messages: [msg('m1', 's1', 1, 'a')], running: true } },
    ]);
    expect(s.messages).toHaveLength(1);
    expect(s.status).toBe('deliberating');
  });

  it('converged sets consensus status', () => {
    const s = fold([
      { type: 'council_start', data: { id: 'c', workflow: 'full', rounds: 3 } },
      { type: 'converged', data: { round: 2 } },
    ]);
    expect(s.converged).toBe(true);
    expect(s.status).toBe('consensus');
  });

  it('verdict and verdict_error are captured', () => {
    const ok = fold([{ type: 'verdict', data: { verdict: { markdown: '## The call' } } }]);
    expect(ok.verdict?.markdown).toBe('## The call');
    const bad = fold([{ type: 'verdict_error', data: { error: 'boom' } }]);
    expect(bad.verdictError).toBe('boom');
  });

  it('council_end maps status: complete vs consensus vs failed', () => {
    expect(fold([{ type: 'council_end', data: { status: 'complete' } }]).status).toBe('complete');
    expect(fold([
      { type: 'converged', data: { round: 2 } },
      { type: 'council_end', data: { status: 'complete' } },
    ]).status).toBe('consensus');
    expect(fold([{ type: 'council_end', data: { status: 'failed' } }]).status).toBe('failed');
    expect(fold([{ type: 'council_end', data: { status: 'stopped' } }]).status).toBe('complete');
  });

  it('stream_end marks done', () => {
    const s = fold([{ type: 'stream_end', data: {} }]);
    expect(s.done).toBe(true);
  });

  it('integration: a full turn streams then finalizes cleanly', () => {
    const s = fold([
      { type: 'council_start', data: { id: 'c', workflow: 'full', rounds: 3 } },
      { type: 'round_start', data: { round: 1 } },
      { type: 'speaker_start', data: { speaker: 's1', label: 'One', round: 1 } },
      { type: 'token', data: { speaker: 's1', delta: 'a' } },
      { type: 'token', data: { speaker: 's1', delta: 'b' } },
      { type: 'message', data: { message: msg('m1', 's1', 1, 'ab') } },
      { type: 'round_end', data: { round: 1 } },
    ]);
    expect(s.messages).toEqual([msg('m1', 's1', 1, 'ab')]);
    expect(s.streaming).toEqual({});
    expect(s.speakingId).toBeNull();
    expect(s.status).toBe('deliberating');
  });
});
