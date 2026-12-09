import { createContext } from 'react';

/**
 * A navigator key (`<projectId>/<chatId>`) -> the name a chat link shows, or null
 * when the list does not know it. ChatPanel provides it from its loaded chat
 * list (a Chief chat reads "Chief"); outside the panel nothing is known.
 */
export const ChatTitles = createContext<(chatKey: string) => string | null>(() => null);
