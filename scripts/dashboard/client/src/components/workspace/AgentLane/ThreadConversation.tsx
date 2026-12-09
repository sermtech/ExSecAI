import { useThreadRecord } from '../../../hooks/useThreads';
import type { Thread } from '../../../lib/types/thread';
import MarkdownView from '../../markdown/MarkdownView';
import { threadTranscript } from '../thread-transcript';

/**
 * The thread's own conversation inside its review pane (CODE-03, calm fixes
 * 2026-10-27): the prompt, the agent's replies, your steering and inline
 * comments, and any error -- read from the thread record, polled while the
 * thread is live. A comment sent from the diff lands here as "You".
 */
export default function ThreadConversation({ wsId, thread, live }: {
  wsId: string;
  thread: Thread;
  live: boolean;
}) {
  const record = useThreadRecord(wsId, thread.id, live);

  if (record.isError) {
    return (
      <div className="flex-1 min-h-0 grid place-items-center px-6 text-center text-cap text-err">
        {(record.error as Error)?.message || 'Could not load the conversation'}
      </div>
    );
  }
  if (record.isPending) {
    return <div className="flex-1 min-h-0 grid place-items-center text-cap text-fg-muted">Loading conversation...</div>;
  }

  const entries = threadTranscript(record.data.prompt ?? '', record.data.events ?? []);
  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3" aria-live="polite">
      {entries.length === 0 && <div className="text-cap text-fg-muted">No messages yet.</div>}
      {entries.map((m, i) => (
        <div key={i} className="min-w-0">
          <div className={`text-mini font-semibold mb-0.5 ${m.role === 'error' ? 'text-err' : 'text-fg-muted'}`}>
            {m.role === 'user' ? 'You' : m.role === 'error' ? 'Error' : (thread.agent || 'Agent')}
          </div>
          {m.role === 'assistant' ? (
            <MarkdownView className="text-body text-fg">{m.text}</MarkdownView>
          ) : (
            <div className={`text-body whitespace-pre-wrap break-words ${m.role === 'error' ? 'text-err' : 'text-fg-2'}`}>{m.text}</div>
          )}
        </div>
      ))}
      {live && thread.status === 'running' && (
        <div className="text-cap text-fg-muted">Working...</div>
      )}
    </div>
  );
}
