// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useLaunchFavorite } from './useLaunchFavorite';
import type { Favorite } from '../lib/types/favorite';

const navigate = vi.fn();
const showToast = vi.fn();
vi.mock('react-router-dom', () => ({ useNavigate: () => navigate }));
const p = vi.hoisted(() => ({ list: [] as unknown[], triggerChat: vi.fn(), markUsed: vi.fn(), runPrompt: vi.fn() }));
vi.mock('./useChatTrigger', () => ({ useChatTrigger: () => ({ triggerChat: p.triggerChat }) }));
vi.mock('./usePrompts', () => ({ usePrompts: () => ({ data: p.list }), useMarkPromptUsed: () => ({ mutate: p.markUsed }) }));
vi.mock('./useRunPrompt', () => ({ useRunPrompt: () => p.runPrompt }));
vi.mock('./useToast', () => ({ useToast: () => ({ showToast }) }));
const showChatNotice = vi.fn();
vi.mock('../lib/chat-notice', () => ({ showChatNotice: (...a: unknown[]) => showChatNotice(...a) }));
vi.mock('../lib/api/tasks', () => ({ runTask: vi.fn() }));

const page = (ref: string): Favorite => ({ id: 'f', type: 'page', ref, label: 'P', order: 0, addedAt: 1 });

beforeEach(() => { vi.clearAllMocks(); p.list = []; });

describe('useLaunchFavorite page guard', () => {
  it('navigates to an in-app route', () => {
    const { result } = renderHook(() => useLaunchFavorite());
    result.current(page('/workspaces/abc?x=1'));
    expect(navigate).toHaveBeenCalledWith('/workspaces/abc?x=1');
  });

  it('refuses a page ref a browser would resolve to another origin', () => {
    const { result } = renderHook(() => useLaunchFavorite());
    for (const ref of ['/\\evil.com', '/\t/evil.com', '//evil.com']) result.current(page(ref));
    expect(navigate).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledTimes(3);
    expect(showToast).toHaveBeenCalledWith('error', expect.stringContaining('Not an in-app page'));
  });
});

describe('useLaunchFavorite prompt', () => {
  const fav = (ref: string): Favorite => ({ id: 'f', type: 'prompt', ref, label: 'Standup', order: 0, addedAt: 1 });
  const plain = { id: 'p1', title: 'Standup', text: 'Write my standup', variables: [] };
  const templ = { id: 'p2', title: 'Reply', text: 'Reply to {{who}}', variables: ['who'] };

  it('runs a prompt without variables', () => {
    p.list = [plain];
    const { result } = renderHook(() => useLaunchFavorite());
    result.current(fav('p1'));
    expect(p.runPrompt).toHaveBeenCalledWith(plain);
  });

  it('never auto-sends unfilled {{variables}}: it puts the text in the composer instead', () => {
    p.list = [templ];
    const { result } = renderHook(() => useLaunchFavorite());
    result.current(fav('p2'));
    expect(p.runPrompt).not.toHaveBeenCalled();
    expect(p.triggerChat).toHaveBeenCalledWith('Reply to {{who}}', { append: true });
    expect(p.markUsed).toHaveBeenCalledWith('p2');
    // On the chat's notice line, beside the composer it filled (lib/chat-notice).
    expect(showChatNotice).toHaveBeenCalledWith('info', expect.stringContaining('who'));
    expect(showToast).not.toHaveBeenCalled();
  });

  it('toasts an error for a prompt that no longer exists', () => {
    const { result } = renderHook(() => useLaunchFavorite());
    result.current(fav('gone'));
    expect(p.runPrompt).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('error', expect.stringContaining('Prompt not found'));
  });
});
