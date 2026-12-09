// Fast mode: a single shared prompt block + resolver, injected into the system
// prompt at every agent bootstrap seam. Same model, same tools; the block only
// says the user is in a hurry -- answer once the needed facts are in, use tools or
// subagents only when they speed the answer up, never guess. (Until 2026-11-04 it
// also asked for a shrink-style de-anchor pass and a fixed 3-part reply, which the
// owner found made Fast feel slower.) Rich UI is off in Fast (core/rich-ui.js).
// Global toggle lives in advanced-settings (fast_mode_enabled); interactive chats
// may carry a per-chat override that wins both ways.

import { readAdvancedSettings } from './file-ops.js';

export const FAST_MODE_BLOCK = `
--- FAST MODE (active) ---
The user is in a hurry. Answer as soon as you have the information you need. No
preamble, no recap, no closing offers. Use tools or subagents only when they make
the answer faster or are required to make it correct. Never guess a fact to save
time; if one missing fact blocks the answer, ask that one question.
--- End Fast Mode ---
`;

// Resolve the effective fast state for a surface.
//   globalFast   - the app-wide setting (advanced-settings.fast_mode_enabled)
//   chatOverride - per-chat tri-state: true/false override the global both ways;
//                  undefined|null means "inherit the global". Surfaces with no
//                  per-chat concept (tasks, councils, live-assist, channels)
//                  pass undefined and simply get the global value.
export function resolveFast(globalFast, chatOverride) {
  if (chatOverride === true || chatOverride === false) return chatOverride;
  return !!globalFast;
}

// The system-prompt text to append, or '' when fast mode is inactive.
export function fastBlockOrEmpty(active) {
  return active ? FAST_MODE_BLOCK : '';
}

// The {fastOverride, fastGlobal} pair every chat websocket payload carries so
// the chat's Fast button reflects the active chat's per-chat override plus the
// app-wide setting. fastOverride is the already-resolved per-chat value
// (true/false, or null to inherit).
export function fastFields(projectRoot, fastOverride) {
  return {
    fastOverride: fastOverride ?? null,
    fastGlobal: !!readAdvancedSettings(projectRoot).fast_mode_enabled,
  };
}
