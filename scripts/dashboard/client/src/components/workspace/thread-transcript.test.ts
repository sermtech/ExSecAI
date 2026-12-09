import { describe, it, expect } from 'vitest';
import { threadTranscript } from './thread-transcript';
import type { ThreadEvent } from '../../lib/types/thread';

const ev = (type: ThreadEvent['type'], extra: Record<string, unknown> = {}): ThreadEvent =>
  ({ ts: '2026-10-27T10:00:00Z', type, ...extra }) as ThreadEvent;

describe('threadTranscript (CODE-03)', () => {
  it('starts with the prompt and keeps the agent replies and the steering in order', () => {
    const out = threadTranscript('Create hello.txt', [
      ev('status_changed', { status: 'running' }),
      ev('step_start', { tool: 'write' }),
      ev('assistant_message', { text: "I'll create that file." }),
      ev('steer', { text: '[Inline diff comment on hello.txt:1]\nsay hello' }),
      ev('assistant_message', { text: 'OK' }),
    ]);
    expect(out.map((m) => [m.role, m.text])).toEqual([
      ['user', 'Create hello.txt'],
      ['assistant', "I'll create that file."],
      ['user', '[Inline diff comment on hello.txt:1]\nsay hello'],
      ['assistant', 'OK'],
    ]);
  });

  it('shows errors and plan feedback, and skips empty or non-message events', () => {
    const out = threadTranscript('', [
      ev('assistant_message', { text: '   ' }),
      ev('plan_rejected', { feedback: 'smaller steps' }),
      ev('error', { error: 'spawn failed' }),
      ev('merged', { baseBranch: 'main' }),
    ]);
    expect(out.map((m) => [m.role, m.text])).toEqual([
      ['user', 'smaller steps'],
      ['error', 'spawn failed'],
    ]);
  });
});
