// Hand-written types for voice-chat-number.js (the client imports it).

export const NUMBER_WORDS: Readonly<Record<string, number>>;
export const CHAT_NUMBER_HOMOPHONES: Readonly<Record<string, number>>;

export function parseChatNumber(text: string, opts?: { homophones?: boolean }): { number: number; rest: string } | null;

export function numberChats(chats: readonly { id: string; archived?: boolean }[]): Array<{ id: string; number: number }>;

export type ChatNumberPick = { chatId: string; number: number } | { error: 'out_of_range'; count: number };

export function chatByNumber(chats: readonly { id: string; archived?: boolean }[], n: number): ChatNumberPick;

export function chatCountLine(phrase: string, n: number, count: number): string;
