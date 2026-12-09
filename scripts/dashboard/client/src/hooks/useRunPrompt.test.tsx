// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { ChatTriggerProvider } from '../contexts/ChatTriggerContext';
import { makeQueryClient } from '../test-utils/chat-surface-fixtures';
import { useChatTrigger } from './useChatTrigger';
import { useRunPrompt } from './useRunPrompt';
import type { ChatDestination } from '../lib/prompt-run-target';
import type { Prompt } from '../lib/types';

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  toast: vi.fn(),
  notice: vi.fn(),
  markUsed: vi.fn(),
}));
vi.mock('../lib/api', async (orig) => ({
  ...(await orig<typeof import('../lib/api')>()),
  fetchSettings: vi.fn(async () => h.settings),
}));
vi.mock('./useToast', () => ({ useToast: () => ({ showToast: h.toast }) }));
// Where the prompt went, or why it was refused, is said on the chat's notice
// line (lib/chat-notice): the run opens the chat, and a toast covered its header.
vi.mock('../lib/chat-notice', () => ({ showChatNotice: (...a: unknown[]) => h.notice(...a) }));
vi.mock('./usePrompts', () => ({ useMarkPromptUsed: () => ({ mutate: h.markUsed }) }));

const AGENT: ChatDestination = {
  kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-1', projectName: 'fw-work', label: 'fw-work / Fix login', harness: 'pi',
};
const TERMINAL: ChatDestination = { kind: 'terminal', projectId: 'fw-work', projectName: 'fw-work', label: 'fw-work / T1', harness: 'pi' };
const prompt = { id: 'p1', title: 'Standup', text: 'Hi {{who}}', variables: ['who'] } as unknown as Prompt;

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={makeQueryClient()}>
      <ChatTriggerProvider>{children}</ChatTriggerProvider>
    </QueryClientProvider>
  );
}

function mount(dest: ChatDestination) {
  const r = renderHook(() => ({ run: useRunPrompt(), ctx: useChatTrigger() }), { wrapper });
  act(() => r.result.current.ctx.setDestination(dest));
  return r;
}

beforeEach(() => {
  h.settings = {};
  vi.clearAllMocks();
});
afterEach(cleanup);

describe('useRunPrompt', () => {
  it('runs in the REMEMBERED target when none is named, and says where it went', async () => {
    h.settings = { prompt_run_target: 'new' };
    const r = mount(AGENT);
    await waitFor(() => expect(r.result.current.ctx.destination).not.toBeNull());
    // The settings query resolves after mount; wait for the remembered value.
    await waitFor(() => {
      act(() => { r.result.current.run(prompt, { who: 'Ana' }); });
      expect(r.result.current.ctx.pendingTrigger?.target).toBe('new');
    });
    expect(r.result.current.ctx.pendingTrigger).toMatchObject({ message: 'Hi Ana', autoSend: true });
    expect(h.notice).toHaveBeenLastCalledWith('success', 'Sent to New chat in fw-work');
    expect(h.toast).not.toHaveBeenCalled();
    expect(h.markUsed).toHaveBeenCalledWith('p1');
  });

  it('a prompt bound to a project carries it on the trigger, so ChatPanel delivers there', () => {
    const r = mount(AGENT);
    const bound = { ...prompt, workspace: 'fw-other', access: 'read-only' } as Prompt;
    act(() => { r.result.current.run(bound, { who: 'Ana' }, 'general'); });
    expect(r.result.current.ctx.pendingTrigger).toMatchObject({ target: 'general', workspace: 'fw-other' });
  });

  it('an explicit target wins over the remembered one', () => {
    const r = mount(AGENT);
    act(() => { r.result.current.run(prompt, { who: 'Ana' }, 'general'); });
    expect(r.result.current.ctx.pendingTrigger?.target).toBe('general');
    expect(h.notice).toHaveBeenLastCalledWith('success', 'Sent to General');
  });

  it("'current' on a terminal is refused before anything is triggered or marked used", () => {
    const r = mount(TERMINAL);
    act(() => { r.result.current.run(prompt, { who: 'Ana' }, 'current'); });
    expect(r.result.current.ctx.pendingTrigger).toBeNull();
    expect(h.markUsed).not.toHaveBeenCalled();
    // A toast: the refusal opens no chat, so a line in a closed panel would go unseen.
    expect(h.toast).toHaveBeenLastCalledWith('error', expect.stringMatching(/terminal/i));
  });
});
