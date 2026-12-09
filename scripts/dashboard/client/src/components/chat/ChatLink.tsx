import { useContext, type ReactNode } from 'react';
import { MessageSquare } from 'lucide-react';
import { ChatTitles } from '../../contexts/chat-titles';
import { ChatNoticeScope } from '../../contexts/chat-notice-scope';
import { openChatFromLink, openChatInPanel } from '../../lib/chat-open';
import { chatHref, chatKeyOfHref, splitChatHandles } from '../../lib/chat-links';

/**
 * A chat address in a reply, drawn as a chip named after the chat
 * (`lib/chat-links`). A tap opens that chat from a link: beside this one where
 * the split view is available, else in its place with a "Back to" row
 * (ChatPanel). An `<a>` on purpose: it sits inside a sentence, which is what the
 * phone touch gate's inline-link exception (WCAG 2.5.8) recognises.
 *
 * In the chat panel the tap opens BESIDE the pane holding the link when that pane
 * is the focused one, and in the focused pane when it is the passive one (a
 * pinned Chief beside a worker chat must stay on screen). Outside the panel
 * (AgentLane, AgentDock) there is no chat to go back to: a plain open.
 */
export function ChatLink({ chatKey }: { chatKey: string }) {
  const title = useContext(ChatTitles)(chatKey);
  const inPanel = useContext(ChatNoticeScope);
  return (
    <a
      href={chatHref(chatKey)}
      onClick={(e) => {
        e.preventDefault();
        if (!inPanel) { openChatInPanel(chatKey); return; }
        const pane = e.currentTarget.closest('[data-split-pane]');
        openChatFromLink(chatKey, !pane || pane.getAttribute('data-focused') === 'true');
      }}
      aria-label={title ? `Open chat ${title}` : 'Open chat'}
      className="inline-flex items-center gap-1 align-baseline mx-0.5 px-1.5 rounded-md border border-line bg-surface-2 text-fg no-underline hover:border-line-strong"
    >
      <MessageSquare className="w-3.5 h-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
      <span>{title ?? 'Open chat'}</span>
    </a>
  );
}

/** Plain text (a user message, e.g. a delivered [Fleet update]) with its chat addresses as chips. */
export function TextWithChatLinks({ text }: { text: string }) {
  return (
    <>
      {splitChatHandles(text).map((part, i) => (typeof part === 'string'
        ? part
        : <ChatLink key={i} chatKey={part.chatKey} />))}
    </>
  );
}

/** The `a` renderer for a reply: a chat link becomes a chip, any other link stays a link. */
export function ReplyLink({ href, children, node: _node, ...props }: { href?: string; children?: ReactNode; node?: unknown } & Record<string, unknown>) {
  const chatKey = chatKeyOfHref(href ?? '');
  if (chatKey) return <ChatLink chatKey={chatKey} />;
  return <a {...props} href={href}>{children}</a>;
}
