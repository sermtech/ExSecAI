import { X, CheckCircle, AlertCircle, Info, AlertTriangle } from 'lucide-react';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { groupNotices, type Notice } from '../../hooks/useNoticeQueue';

const ICON = { success: CheckCircle, error: AlertCircle, warning: AlertTriangle, info: Info };
const ICON_COLOR = { success: 'text-ok', error: 'text-err', warning: 'text-warn', info: 'text-accent' };

/**
 * The chat panel's notice line (`lib/chat-notice`): one row per notice, at the
 * foot of the panel below every pane, so neither the phone navigator sheet nor a
 * desktop overlay pane covers it. It takes its own space and covers nothing -- a
 * toast about a chat covered the chat header on a phone. Text wraps: a refusal
 * or a server's failure message does not fit one phone line.
 * Identical notices collapse with a count, as toasts do (`groupNotices`).
 */
export function ChatNotices({ notices, onHide }: { notices: Notice[]; onHide: (id: string) => void }) {
  if (notices.length === 0) return null;
  return (
    <div role="status" aria-label="Chat notices" className="border-t border-line">
      {groupNotices(notices).map((items) => {
        const notice = items[0];
        const Icon = ICON[notice.type];
        return (
          <div key={notice.id} className="flex items-center gap-2 px-3 py-1 text-sm text-fg">
            <Icon className={`w-4 h-4 shrink-0 ${ICON_COLOR[notice.type]}`} aria-hidden="true" />
            <span className="flex-1 min-w-0 break-words">
              {notice.message}
              {items.length > 1 && <span className="ml-2 text-fg-muted tabular-nums">x{items.length}</span>}
            </span>
            {notice.action && (
              <Button size="sm" variant="ghost" onClick={() => { onHide(notice.id); notice.action!.onClick(); }}>
                {notice.action.label}
              </Button>
            )}
            <IconButton icon={X} size="sm" label="Dismiss" onClick={() => items.forEach((n) => onHide(n.id))} />
          </div>
        );
      })}
    </div>
  );
}
