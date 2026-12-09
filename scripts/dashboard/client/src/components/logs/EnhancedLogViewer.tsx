import { useState, useEffect } from 'react';
import { ChevronDown, ChevronRight, Wrench, AlertCircle, Info, User, Bot, Copy, Check } from 'lucide-react';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';

interface ContentBlock {
  type: string;
  text?: string;
  name?: string;
  input?: unknown;
  content?: unknown;
}

interface SessionEvent {
  _index?: number;
  type: string;
  role?: string;
  content?: ContentBlock[];
  content_block?: ContentBlock;
  delta?: ContentBlock & { text?: string };
  stop_reason?: string;
  model?: string;
  usage?: { input_tokens: number; output_tokens: number };
  [key: string]: unknown;
}

interface SessionData {
  events: SessionEvent[];
  sessionFile: string | null;
}

interface EnhancedLogViewerProps {
  taskName: string;
  fallbackLines?: string[];
  streamEvents?: SessionEvent[];
}

export function EnhancedLogViewer({ taskName, fallbackLines = [], streamEvents }: EnhancedLogViewerProps) {
  const [sessionData, setSessionData] = useState<SessionData | null>(null);
  const [loading, setLoading] = useState(true);
  const [expandedItems, setExpandedItems] = useState<Set<number>>(new Set());
  // Fetch session events
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    // If streamEvents provided, use them directly (ralph loops, workflow branches)
    if (streamEvents && streamEvents.length > 0) {
      setSessionData({ events: streamEvents, sessionFile: null });
      setLoading(false);
      return;
    }

    if (!taskName) {
      setLoading(false);
      return;
    }

    const url = taskName.includes('/')
      ? `/api/tasks/by-name/${taskName}/session-events`
      : `/api/tasks/${encodeURIComponent(taskName)}/session-events`;

    fetch(url)
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then(data => {
        setSessionData(data);
        setLoading(false);
      })
      .catch(() => {
        setSessionData(null);
        setLoading(false);
      });
  }, [taskName, streamEvents]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const toggleExpand = (index: number) => {
    const newSet = new Set(expandedItems);
    if (newSet.has(index)) {
      newSet.delete(index);
    } else {
      newSet.add(index);
    }
    setExpandedItems(newSet);
  };

  const expandAll = () => {
    if (!sessionData) return;
    setExpandedItems(new Set(sessionData.events.map((_, i) => i)));
  };

  const collapseAll = () => {
    setExpandedItems(new Set());
  };

  if (loading) {
    return <div className="p-4 text-[var(--text-tertiary)]">Loading session data...</div>;
  }

  // If no structured events, fall back to plain log lines
  if (!sessionData || !sessionData.events || sessionData.events.length === 0) {
    if (fallbackLines.length === 0) {
      return <div className="p-4 text-[var(--text-tertiary)]">No log entries yet</div>;
    }
    return (
      <div className="log-viewer p-4 max-h-[400px] overflow-y-auto font-mono text-cap">
        {[...fallbackLines].reverse().map((line, i) => {
          const originalIndex = fallbackLines.length - 1 - i;
          return (
            <div key={originalIndex} className="py-0.5 text-fg-2 hover:text-fg transition-colors">
              <span className="text-[var(--text-tertiary)] mr-3 select-none inline-block w-10 text-right">{originalIndex + 1}</span>
              {line}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Toolbar */}
      <div className="flex items-center justify-between px-4 py-2 border-b border-line shrink-0">
        <div className="flex items-center gap-2">
          <span className="text-mini text-[var(--text-tertiary)]">
            {sessionData.events.length} events
          </span>
          {sessionData.sessionFile && (
            <span className="text-micro font-mono text-fg-muted truncate max-w-[200px]">
              {sessionData.sessionFile}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" onClick={expandAll}>
            Expand All
          </Button>
          <Button variant="ghost" size="sm" onClick={collapseAll}>
            Collapse All
          </Button>
        </div>
      </div>

      {/* Events list */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {[...sessionData.events].reverse().map((event, reverseIdx) => {
          const originalIndex = sessionData.events.length - 1 - reverseIdx;
          return (
            <LogEventEntry
              key={originalIndex}
              event={event}
              index={originalIndex}
              isExpanded={expandedItems.has(originalIndex)}
              onToggle={() => toggleExpand(originalIndex)}
            />
          );
        })}
      </div>
    </div>
  );
}

interface LogEventEntryProps {
  event: SessionEvent;
  index: number;
  isExpanded: boolean;
  onToggle: () => void;
}

function LogEventEntry({ event, index, isExpanded, onToggle }: LogEventEntryProps) {
  const [copied, setCopied] = useState(false);

  type EventCategory = 'tool' | 'tool-result' | 'user' | 'assistant' | 'error' | 'system';

  const getEventCategory = (): EventCategory => {
    // Check for tool use/result
    if (event.type === 'content_block_start' || event.type === 'content_block_delta') {
      const content = event.content_block || event.delta;
      if (content?.type === 'tool_use') return 'tool';
      if (content?.type === 'tool_result') return 'tool-result';
    }

    // Check role
    if (event.role === 'user') return 'user';
    if (event.role === 'assistant') return 'assistant';

    // Check for tool calls in content
    if (event.content) {
      for (const block of event.content) {
        if (block.type === 'tool_use') return 'tool';
        if (block.type === 'tool_result') return 'tool-result';
      }
      if (event.content.some(b => b.type === 'text')) return 'assistant';
    }

    // Message types
    if (event.type === 'message_start') return 'system';
    if (event.type === 'message_delta') return 'assistant';
    if (event.type === 'message_stop') return 'system';

    return 'system';
  };

  const getEventIcon = () => {
    const cat = getEventCategory();
    switch (cat) {
      case 'tool': return <Wrench className="w-3.5 h-3.5 text-info" />;
      case 'tool-result': return <Wrench className="w-3.5 h-3.5 text-ok" />;
      case 'user': return <User className="w-3.5 h-3.5 text-purple-400" />;
      case 'assistant': return <Bot className="w-3.5 h-3.5 text-emerald-400" />;
      case 'error': return <AlertCircle className="w-3.5 h-3.5 text-err" />;
      case 'system': return <Info className="w-3.5 h-3.5 text-fg-muted" />;
    }
  };

  // tool / tool-result / error / system map to info / ok / err / fg-muted; user
  // (purple) and assistant (emerald) are speaker hues with no semantic token.
  const getCategoryColor = () => {
    const cat = getEventCategory();
    switch (cat) {
      case 'tool': return 'border-l-info/50 hover:bg-info/5';
      case 'tool-result': return 'border-l-ok/50 hover:bg-ok/5';
      case 'user': return 'border-l-purple-500/50 hover:bg-purple-500/5';
      case 'assistant': return 'border-l-emerald-500/50 hover:bg-emerald-500/5';
      case 'error': return 'border-l-err/50 hover:bg-err/5';
      case 'system': return 'border-l-fg-muted/50 hover:bg-fg-muted/5';
    }
  };

  const getSummary = () => {
    const cat = getEventCategory();

    // Tool use
    if (cat === 'tool') {
      if (event.content) {
        const toolBlock = event.content.find(b => b.type === 'tool_use');
        if (toolBlock) return `Tool: ${toolBlock.name}`;
      }
      const block = (event.content_block || event.delta) as { name?: string };
      if (block?.name) return `Tool: ${block.name}`;
    }

    // Tool result
    if (cat === 'tool-result') {
      return 'Tool Result';
    }

    // User message
    if (cat === 'user' && event.content) {
      const textBlock = event.content.find(b => b.type === 'text');
      if (textBlock?.text) {
        const text = String(textBlock.text);
        return text.length > 80 ? text.slice(0, 80) + '...' : text;
      }
    }

    // Assistant message
    if (cat === 'assistant' && event.content) {
      const textBlock = event.content.find(b => b.type === 'text');
      if (textBlock?.text) {
        const text = String(textBlock.text);
        return text.length > 80 ? text.slice(0, 80) + '...' : text;
      }
    }

    // Delta content
    if (event.type === 'content_block_delta') {
      const delta = event.delta as { text?: string };
      if (delta?.text) {
        return delta.text.length > 80 ? delta.text.slice(0, 80) + '...' : delta.text;
      }
    }

    return event.type;
  };

  const getDetails = () => {
    const cat = getEventCategory();

    // Tool use - show input
    if (cat === 'tool') {
      if (event.content) {
        const toolBlock = event.content.find(b => b.type === 'tool_use');
        if (toolBlock?.input) return toolBlock.input;
      }
      const block = (event.content_block || event.delta) as { input?: unknown };
      if (block?.input) return block.input;
    }

    // Tool result - show content
    if (cat === 'tool-result') {
      if (event.content) {
        const resultBlock = event.content.find(b => b.type === 'tool_result');
        if (resultBlock?.content) return resultBlock.content;
      }
    }

    // Text content
    if (event.content) {
      const textBlock = event.content.find(b => b.type === 'text');
      if (textBlock?.text) return textBlock.text;
    }

    // Full event for system messages
    return event;
  };

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    const details = getDetails();
    const text = typeof details === 'string' ? details : JSON.stringify(details, null, 2);
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const details = getDetails();
  const hasDetails = details && (typeof details !== 'object' || Object.keys(details).length > 0);

  return (
    <div className={`border-l-2 ${getCategoryColor()} transition-colors rounded-r`}>
      <button
        type="button"
        aria-expanded={hasDetails ? isExpanded : undefined}
        className="w-full text-left flex items-center gap-2 px-2 py-1.5 coarse:min-h-11 cursor-pointer select-none"
        onClick={onToggle}
      >
        <span className="text-fg-muted text-micro font-mono w-6 text-right shrink-0">
          {index + 1}
        </span>
        {hasDetails ? (
          isExpanded ? (
            <ChevronDown className="w-3 h-3 text-[var(--text-tertiary)] shrink-0" />
          ) : (
            <ChevronRight className="w-3 h-3 text-[var(--text-tertiary)] shrink-0" />
          )
        ) : (
          <span className="w-3 shrink-0" />
        )}
        {getEventIcon()}
        <span className="text-cap text-fg-2 truncate flex-1">
          {getSummary()}
        </span>
        {event.usage && (
          <span className="text-micro font-mono text-fg-muted shrink-0">
            {event.usage.input_tokens + event.usage.output_tokens} tok
          </span>
        )}
      </button>

      {isExpanded && hasDetails && (
        <div className="ml-12 mr-2 mb-2 relative">
          <div className="absolute top-1 right-1 z-sticky">
            <IconButton icon={copied ? Check : Copy} label={copied ? 'Copied' : 'Copy'} size="sm" onClick={handleCopy} />
          </div>
          <pre className="p-3 pr-8 coarse:pr-12 rounded bg-black/30 text-mini font-mono text-fg-2 overflow-x-auto max-h-[300px] overflow-y-auto whitespace-pre-wrap break-words">
            {typeof details === 'string' ? details : JSON.stringify(details, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}
