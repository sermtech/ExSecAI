import { fetchChatProjects, createProjectChat, GENERAL_PROJECT_ID, type ChatProject } from './api/chat-projects';
import { MAIN_CHAT_WORKSPACE_ID } from './voiceRouting';
import { GENERAL_MANAGER_AGENT } from '../components/chat/nav/nav-model';
import { chatNavKey, defaultChatIdOf, mostRecentChatOf } from '../components/chat/nav/nav-adapter';
import type { RosterTarget } from './roster-target';
import { chatByNumber, type ChatNumberPick } from './voiceChatNumber';

/** What the chat window shows: its active agent chat, and every open agent tab. */
export interface ChatsOnScreen {
  displayed: RosterTarget | null;
  openChats: readonly RosterTarget[];
}

const NOTHING_ON_SCREEN: ChatsOnScreen = { displayed: null, openChats: [] };

/**
 * THE ONE RULE for which chat of a workspace a spoken turn reaches, and which
 * chat the panel opens when a view names only the workspace (2026-10-29, chat
 * UX finding V1): the chat ON SCREEN if it is this workspace's; else an OPEN
 * tab of it (the most recently updated if several); else the workspace's
 * default -- pinned first, then most recently UPDATED (`defaultChatIdOf`, the
 * server's `defaultChatId` rule). An open tab whose chat the list no longer
 * holds is skipped rather than guessed at. Null when the workspace has no live
 * chat yet.
 */
export function pickWorkspaceChat(project: ChatProject, onScreen: ChatsOnScreen): string | null {
  if (onScreen.displayed?.workspaceId === project.id) return onScreen.displayed.chatId;
  const open = new Set(onScreen.openChats.filter((t) => t.workspaceId === project.id).map((t) => t.chatId));
  const openTab = mostRecentChatOf(project.chats.filter((c) => open.has(c.id)));
  return openTab?.id ?? defaultChatIdOf(project);
}

/**
 * Chats discarded from the header's New toast stay on the server for the Undo
 * window but are hidden from the navigator, so the badge does not number them.
 * ChatPanel records them here (by nav key) so a spoken "chat N" counts the same
 * list the badge shows.
 */
const pendingDiscard = new Set<string>();
export function setChatPendingDiscard(navKey: string, pending: boolean): void {
  if (pending) pendingDiscard.add(navKey);
  else pendingDiscard.delete(navKey);
}

/**
 * The chat a spoken "chat N" names in a workspace (core/voice-chat-number.js:
 * unarchived, newest id first), or the refusal with the count. The main-chat id
 * names General, whose Chief chats are never counted (nav-model#voiceChatNumbers,
 * the badge). Reads the live list and fails loudly on an unknown or unreadable
 * workspace, as below.
 */
export async function resolveChatByNumber(workspaceId: string, n: number): Promise<ChatNumberPick> {
  const { projects } = await fetchChatProjects();
  const projectId = workspaceId === MAIN_CHAT_WORKSPACE_ID ? GENERAL_PROJECT_ID : workspaceId;
  const project = projects.find((p) => p.id === projectId);
  if (!project) throw new Error(`Unknown workspace: ${workspaceId}`);
  if (project.error) throw new Error(`Cannot read the chats of ${project.name}: ${project.error}`);
  return chatByNumber(project.chats.filter((c) => c.agent !== GENERAL_MANAGER_AGENT
    && !pendingDiscard.has(chatNavKey(projectId, c.id))), n);
}

/**
 * `pickWorkspaceChat` against the live list, creating a pi chat when the
 * workspace has none -- so a workspace-agent socket is always opened BOUND to a
 * named chat and the server never picks one (2026-10-15). Used by the mission
 * page on entry (nothing on screen) and by a spoken turn to an agent.
 *
 * The chat on screen is answered BEFORE the list is read: it is the picker's
 * first rule and needs no list, so a turn to the displayed chat costs no
 * request and cannot fail on one.
 *
 * Fails loudly on an unknown workspace or one whose chats could not be read:
 * an unreadable list says nothing about which chats exist, and creating a
 * chat on that guess would scatter turns into a fresh one.
 */
export async function resolveWorkspaceChat(workspaceId: string, onScreen: ChatsOnScreen = NOTHING_ON_SCREEN): Promise<string> {
  if (onScreen.displayed?.workspaceId === workspaceId) return onScreen.displayed.chatId;
  const { projects } = await fetchChatProjects();
  const project = projects.find((p) => p.id === workspaceId);
  if (!project) throw new Error(`Unknown workspace: ${workspaceId}`);
  if (project.error) throw new Error(`Cannot read the chats of ${project.name}: ${project.error}`);
  const existing = pickWorkspaceChat(project, onScreen);
  if (existing) return existing;
  const { chat } = await createProjectChat(workspaceId, 'pi');
  return chat.id;
}
