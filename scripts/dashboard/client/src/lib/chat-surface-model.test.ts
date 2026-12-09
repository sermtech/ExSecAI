// @vitest-environment node
/**
 * The four capability profiles, pinned against each other.
 *
 * TypeScript already enforces that every profile names every flag (they are all
 * typed ChatSurfaceCaps). What the compiler cannot say is WHY a flag holds its
 * value -- and this file's history is exactly that kind of drift: `factory` is
 * false on the workspace agent by owner DECISION, not omission. So these tests
 * pin the relationships, not the shapes.
 */
import { describe, it, expect } from 'vitest';
import {
  FULL_CHAT_CAPS,
  WORKSPACE_AGENT_CAPS,
  DOCK_CHAT_CAPS,
  CHAT_WINDOW_AGENT_CAPS,
  type ChatSurfaceCaps,
} from './chat-surface-model';

describe('chat surface capability profiles', () => {
  it('FULL_CHAT_CAPS is every capability on -- the base the others subtract from', () => {
    for (const [key, value] of Object.entries(FULL_CHAT_CAPS)) {
      expect(value, `FULL_CHAT_CAPS.${key}`).toBe(true);
    }
  });

  it('CHAT_WINDOW_AGENT_CAPS differs from WORKSPACE_AGENT_CAPS ONLY in layoutControls', () => {
    // The chat-window agent view is the workspace agent's conversation shown in
    // the floating panel. Same socket, same message types -- so every flag that
    // describes the SOCKET must match, or one of the two is lying about what
    // the wire implements. layoutControls is the one honest difference: this
    // view replaces ChatPanel's header while displayed, and the panel's
    // close/fullscreen/dock controls must not vanish with it.
    const keys = Object.keys(WORKSPACE_AGENT_CAPS) as (keyof ChatSurfaceCaps)[];
    for (const key of keys) {
      if (key === 'layoutControls') continue;
      expect(CHAT_WINDOW_AGENT_CAPS[key], `CHAT_WINDOW_AGENT_CAPS.${key}`)
        .toBe(WORKSPACE_AGENT_CAPS[key]);
    }
    expect(CHAT_WINDOW_AGENT_CAPS.layoutControls).toBe(true);
    expect(WORKSPACE_AGENT_CAPS.layoutControls).toBe(false);
  });

  it('keeps the deliberate refusals off on every workspace-backed profile', () => {
    // tabs: the terminal is a main-chat tab only. factory: cancelled by the
    // owner on 2026-08-09. ambient: a full-viewport takeover launched from an
    // embedded surface would cover its own host.
    for (const caps of [WORKSPACE_AGENT_CAPS, CHAT_WINDOW_AGENT_CAPS, DOCK_CHAT_CAPS]) {
      expect(caps.tabs).toBe(false);
      expect(caps.factory).toBe(false);
      expect(caps.ambient).toBe(false);
    }
  });
});
