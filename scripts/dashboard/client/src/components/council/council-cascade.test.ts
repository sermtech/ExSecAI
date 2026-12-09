/**
 * Pure mirror of the server's council cascade
 * (lib/council/council-sessions.js resolveBackend/resolveModel), so the UI can
 * say which harness and which model will actually run a seat, and where that
 * value came from. Kept pure and separately tested because getting it wrong
 * means the dashboard lies about what is deciding.
 */
import { describe, it, expect } from 'vitest';
import {
  resolveSeatBackend, resolveCouncilBackend, resolveSeatModel, resolveCouncilModel,
  backendLabel, shortModelName, describeModel, describeBackend,
} from './council-cascade';

describe('resolveSeatBackend', () => {
  it('prefers the seat value', () => {
    expect(resolveSeatBackend('claude', 'pi')).toEqual({ value: 'claude', origin: 'seat' });
  });
  it('falls through to the council value when the seat inherits', () => {
    expect(resolveSeatBackend(null, 'claude-code')).toEqual({ value: 'claude-code', origin: 'council' });
  });
  it('lands on pi when neither tier is set', () => {
    expect(resolveSeatBackend(null, null)).toEqual({ value: 'pi', origin: 'default' });
  });
  it('treats an absent seat backend as an explicit pi, matching the server', () => {
    expect(resolveSeatBackend(undefined, 'claude-code')).toEqual({ value: 'pi', origin: 'seat' });
  });
});

describe('resolveCouncilBackend', () => {
  it('reports the council value when set', () => {
    expect(resolveCouncilBackend('claude-code')).toEqual({ value: 'claude-code', origin: 'council' });
  });
  it('reports the pi default when unset', () => {
    expect(resolveCouncilBackend(null)).toEqual({ value: 'pi', origin: 'default' });
  });
});

describe('resolveSeatModel', () => {
  const settings = 'zen_bridge/deepseek-v4-flash-free';
  it('prefers the seat model', () => {
    expect(resolveSeatModel('openai/gpt-x', 'anthropic/opus', settings))
      .toEqual({ value: 'openai/gpt-x', origin: 'seat' });
  });
  it('falls through to the council model', () => {
    expect(resolveSeatModel(null, 'anthropic/opus', settings))
      .toEqual({ value: 'anthropic/opus', origin: 'council' });
  });
  it('falls through to the settings default model', () => {
    expect(resolveSeatModel(null, null, settings))
      .toEqual({ value: settings, origin: 'settings' });
  });
  it('reports the harness default when nothing is configured anywhere', () => {
    expect(resolveSeatModel(null, null, null)).toEqual({ value: null, origin: 'harness' });
  });
});

describe('resolveCouncilModel', () => {
  it('skips the seat tier', () => {
    expect(resolveCouncilModel('anthropic/opus', 'zen/x')).toEqual({ value: 'anthropic/opus', origin: 'council' });
    expect(resolveCouncilModel(null, 'zen/x')).toEqual({ value: 'zen/x', origin: 'settings' });
  });
});

describe('labels', () => {
  it('names both claude spellings the same way', () => {
    expect(backendLabel('pi')).toBe('Pi');
    expect(backendLabel('claude')).toBe('Claude Code');
    expect(backendLabel('claude-code')).toBe('Claude Code');
  });
  it('shortens a provider-qualified spec to its model id', () => {
    expect(shortModelName('zen_bridge/deepseek-v4-flash-free')).toBe('deepseek-v4-flash-free');
    expect(shortModelName('sonnet')).toBe('sonnet');
  });
  it('never says only "default" -- it always names the model and its source', () => {
    expect(describeModel({ value: 'zen_bridge/deepseek-v4-flash-free', origin: 'settings' }))
      .toBe('deepseek-v4-flash-free (Settings default)');
    expect(describeModel({ value: 'anthropic/opus', origin: 'council' })).toBe('opus (council)');
    expect(describeModel({ value: 'anthropic/opus', origin: 'seat' })).toBe('opus (this seat)');
    expect(describeModel({ value: null, origin: 'harness' })).toBe('harness default (no model set in Settings)');
  });
  it('names the harness and its source', () => {
    expect(describeBackend({ value: 'claude-code', origin: 'council' })).toBe('Claude Code (council)');
    expect(describeBackend({ value: 'pi', origin: 'seat' })).toBe('Pi (this seat)');
    expect(describeBackend({ value: 'pi', origin: 'default' })).toBe('Pi (default)');
  });
});
