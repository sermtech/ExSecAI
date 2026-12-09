import BottomSheet from '../ui/BottomSheet';
import type { ChatState } from './nav/types';
import type { ChatTabView } from './ChatTabs';
import OpenChatsList, { type RunningChatView } from './OpenChatsList';

export interface ChatTabsSheetProps {
  tabs: ChatTabView[];
  activeKey: string;
  onActivate: (key: string) => void;
  onClose: (key: string) => void;
  /** The loudest state across every chat, for the "All chats" row's dot. */
  navLoudest?: ChatState;
  running?: RunningChatView[];
  onOpenRunning?: (key: string) => void;
  onOpenNav: () => void;
  onOpenFiles: () => void;
  onNewChat: () => void;
  onOpenTerminal: () => void;
  /** Close the sheet. */
  onDismiss: () => void;
}

/**
 * THE PHONE'S OPEN CHATS (calm fixes, 2026-10-27, CHAT-03; calm D11). A phone
 * draws no tab strip and no Chat | Terminal switch: the header's title opens
 * this sheet, which carries every path they had -- switch to an open chat,
 * close one, every chat (the navigator), a new chat, a terminal and Files. The
 * rows are `OpenChatsList`, the same list the desktop header title opens as a
 * menu. Picking anything but a Close dismisses it.
 */
export default function ChatTabsSheet({
  tabs, activeKey, onActivate, onClose, navLoudest, running, onOpenRunning, onOpenNav, onOpenFiles, onNewChat, onOpenTerminal, onDismiss,
}: ChatTabsSheetProps) {
  return (
    <BottomSheet label="Open chats" onClose={onDismiss}>
      <OpenChatsList
        variant="sheet"
        tabs={tabs}
        activeKey={activeKey}
        onActivate={onActivate}
        onClose={onClose}
        onAllChats={onOpenNav}
        onNewChat={onNewChat}
        onOpenTerminal={onOpenTerminal}
        onOpenFiles={onOpenFiles}
        navLoudest={navLoudest}
        running={running}
        onOpenRunning={onOpenRunning}
        onDone={onDismiss}
      />
    </BottomSheet>
  );
}
