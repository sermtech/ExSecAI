/**
 * chat-activity-window.js -- the ONE source of truth for "recent" in the chat
 * Active group and the server-side fleet view: a chat counts as active when it
 * is live or its last activity is within this window.
 *
 * The browser cannot import this file, so
 * `scripts/dashboard/client/src/components/chat/nav/nav-model.ts` keeps a hand
 * mirror, pinned by `nav-model.drift.test.ts`.
 */
export const RECENT_ACTIVE_WINDOW_MS = 4 * 60 * 60 * 1000;
