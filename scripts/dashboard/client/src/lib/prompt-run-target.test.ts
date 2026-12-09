import { describe, it, expect } from 'vitest';
import { planPromptRun, targetLabel, type ChatDestination } from './prompt-run-target';

const MAIN: ChatDestination = { kind: 'main', projectName: 'General', label: 'General / Morning notes', harness: 'pi' };
const AGENT: ChatDestination = {
  kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-1', harness: 'claude-code',
  projectName: 'fw-work', label: 'fw-work / Fix login',
};
const TERM_GENERAL: ChatDestination = { kind: 'terminal', projectId: 'general', projectName: 'General', harness: 'pi', label: 'General / Terminal' };
const TERM_PROJECT: ChatDestination = { kind: 'terminal', projectId: 'fw-work', projectName: 'fw-work', harness: 'pi', label: 'fw-work / T1' };

describe('planPromptRun', () => {
  it('general always goes to the General main chat, whatever is on screen', () => {
    for (const d of [MAIN, AGENT, TERM_PROJECT]) expect(planPromptRun('general', d)).toEqual({ kind: 'send-main' });
  });

  it('current on the main tab is the General main chat', () => {
    expect(planPromptRun('current', MAIN)).toEqual({ kind: 'send-main' });
  });

  it('current on an agent tab goes into THAT chat', () => {
    expect(planPromptRun('current', AGENT)).toEqual({ kind: 'send-agent', workspaceId: 'fw-work', chatId: 'ac-1' });
  });

  it('current on a terminal tab is refused, naming why -- a terminal is not a chat', () => {
    const plan = planPromptRun('current', TERM_PROJECT);
    expect(plan.kind).toBe('refuse');
    expect(plan.kind === 'refuse' && plan.reason).toMatch(/terminal/i);
  });

  it('new on the main tab is a new General session', () => {
    expect(planPromptRun('new', MAIN)).toEqual({ kind: 'new-main' });
  });

  it('new on an agent tab is a new chat in the same project on the same harness', () => {
    expect(planPromptRun('new', AGENT)).toEqual({ kind: 'new-agent', workspaceId: 'fw-work', harness: 'claude-code' });
  });

  it("new on a terminal tab follows the terminal's project", () => {
    expect(planPromptRun('new', TERM_GENERAL)).toEqual({ kind: 'new-main' });
    expect(planPromptRun('new', TERM_PROJECT)).toEqual({ kind: 'new-agent', workspaceId: 'fw-work', harness: 'pi' });
  });
});

describe('planPromptRun with a prompt workspace', () => {
  it('current on an agent chat already in that workspace sends into that chat', () => {
    expect(planPromptRun('current', AGENT, 'fw-work')).toEqual({ kind: 'send-agent', workspaceId: 'fw-work', chatId: 'ac-1' });
  });

  it('current elsewhere starts a new chat in the prompt workspace on the tab harness', () => {
    expect(planPromptRun('current', MAIN, 'other')).toEqual({ kind: 'new-agent', workspaceId: 'other', harness: 'pi' });
    expect(planPromptRun('current', AGENT, 'other')).toEqual({ kind: 'new-agent', workspaceId: 'other', harness: 'claude-code' });
  });

  it('a terminal tab is not refused: the prompt has its own project', () => {
    expect(planPromptRun('current', TERM_PROJECT, 'other')).toEqual({ kind: 'new-agent', workspaceId: 'other', harness: 'pi' });
  });

  it('general and new also open a new chat in the prompt workspace', () => {
    expect(planPromptRun('general', MAIN, 'other')).toEqual({ kind: 'new-agent', workspaceId: 'other', harness: 'pi' });
    expect(planPromptRun('new', AGENT, 'other')).toEqual({ kind: 'new-agent', workspaceId: 'other', harness: 'claude-code' });
  });

  it('the label agrees with the plan', () => {
    expect(targetLabel('current', AGENT, 'fw-work')).toBe('fw-work / Fix login');
    expect(targetLabel('current', MAIN, 'other')).toBe('New chat in other');
    expect(targetLabel('general', MAIN, 'other')).toBe('New chat in other');
  });
});

describe('targetLabel', () => {
  it('names the chat a click would reach', () => {
    expect(targetLabel('current', AGENT)).toBe('fw-work / Fix login');
    expect(targetLabel('general', AGENT)).toBe('General');
    expect(targetLabel('new', AGENT)).toBe('New chat in fw-work');
    expect(targetLabel('new', MAIN)).toBe('New chat in General');
    expect(targetLabel('new', TERM_PROJECT)).toBe('New chat in fw-work');
  });
});

describe('targetLabel with a project name', () => {
  it('names the project by its display name when given', () => {
    const dest = { kind: 'main', projectName: 'General', label: 'General', harness: 'pi' } as const;
    expect(targetLabel('general', dest, 'fw-a', 'Anita')).toBe('New chat in Anita');
    expect(targetLabel('general', dest, 'fw-a')).toBe('New chat in fw-a');
  });
});
