import { createContext } from 'react';

/**
 * True inside the chat panel. Code shared between the chat panel and other
 * surfaces (the workspace agent socket also runs on the workspace page) reads
 * it through `useSurfaceNotice` to put a notice on the chat's own line when it
 * runs in the panel, and in a toast anywhere else.
 */
export const ChatNoticeScope = createContext(false);
