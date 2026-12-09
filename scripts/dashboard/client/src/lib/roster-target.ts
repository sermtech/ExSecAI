/**
 * One workspace chat a spoken turn can reach (hooks/useRosterChatHost.tsx).
 * Every roster socket is BOUND to one chat (2026-10-15), so the host keys its
 * sockets by workspace AND chat: the displayed chat and a different chat of the
 * same workspace still finishing a reply are two sockets.
 */
export interface RosterTarget {
  workspaceId: string;
  chatId: string;
}

/** The host's key for a target's socket. */
export function rosterTargetKey(target: RosterTarget): string {
  return `${target.workspaceId}/${target.chatId}`;
}
