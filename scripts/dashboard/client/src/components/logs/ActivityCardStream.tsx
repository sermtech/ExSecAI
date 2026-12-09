import { useState, useEffect, useRef, useCallback } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Terminal,
  FileText,
  Brain,
  Pencil,
  Info,
  AlertCircle,
  Copy,
  Check,
  List,
  LayoutGrid,
  ChevronsUpDown,
  ChevronsDownUp,
} from 'lucide-react';
import type { ActivityCard } from '../../lib/types';
import { parseSessionEvents, mergeLogLines, parseLogLine, createStreamParser } from './parseLogEvents';
import { useEventStream } from '../../hooks/useEventStream';
import { EnhancedLogViewer } from './EnhancedLogViewer';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';

// ---- Card categories ----
// The category is carried by the card's ICON (and its colour) only. Cards used
// to carry a 2px coloured left bar per category; the calm rules forbid coloured
// left borders (TASKS-23), so every card is the same neutral box.

type CardCategory = 'error' | 'system' | 'thinking' | 'bash' | 'read' | 'write' | 'memory' | 'default';

function getCardCategory(card: ActivityCard): CardCategory {
  if (card.type === 'error') return 'error';
  if (card.type === 'system') return 'system';
  if (card.type === 'thinking') return 'thinking';
  if (card.toolName === 'bash') return 'bash';
  if (card.toolName === 'read') return 'read';
  if (card.toolName === 'write' || card.toolName === 'edit') return 'write';
  if (card.toolName === 'memory_search' || card.toolName === 'memory_write') return 'memory';
  return 'default';
}

// ---- Component Props ----

interface ActivityCardStreamProps {
  taskName: string;
  fallbackLines?: string[];
  streamLines?: string[];
  isRunning?: boolean;
  staticLines?: string[]; // Raw JSONL lines for static file preview mode; skips all server fetching
  jsonlUrl?: string | null; // Custom JSONL SSE URL (overrides task-based URL construction)
}

const EXPANDED_COUNT = 3; // Keep last N cards expanded

export function ActivityCardStream({
  taskName,
  fallbackLines = [],
  streamLines = [],
  isRunning = false,
  staticLines,
  jsonlUrl,
}: ActivityCardStreamProps) {
  const [cards, setCards] = useState<ActivityCard[]>([]);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [showRaw, setShowRaw] = useState(false);
  const [usingJsonlStream, setUsingJsonlStream] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const prevStreamLenRef = useRef(0);
  const userToggledIdsRef = useRef<Set<string>>(new Set());
  const streamParserRef = useRef(createStreamParser());
  const wasRunningRef = useRef(isRunning);

  // JSONL event stream URL (only when task is running)
  // When jsonlUrl is provided, use it directly (for ralph loops, workflow branches, etc.)
  const jsonlStreamUrl = jsonlUrl !== undefined
    ? jsonlUrl
    : (taskName && isRunning
        ? (taskName.includes('/')
            ? `/api/logs/stream/task/by-name/${taskName}/events`
            : `/api/logs/stream/task/${encodeURIComponent(taskName)}/events`)
        : null);

  const { events: streamEvents, connected: jsonlConnected } = useEventStream(jsonlStreamUrl);

  // Reset parser state when task changes
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    streamParserRef.current.reset();
    prevStreamLenRef.current = 0;
    setCards([]);
    setUsingJsonlStream(false);
    setLoading(true);
    userToggledIdsRef.current.clear();
  }, [taskName, jsonlUrl]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Static mode: parse provided JSONL lines directly, skip all server fetching
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!staticLines || staticLines.length === 0) return;
    const parsed = staticLines
      .filter(l => l.trim())
      .map(l => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean);
    setCards(parseSessionEvents(parsed));
    setLoading(false);
  }, [staticLines]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Session events URL helper (skip when using custom jsonlUrl -- no task-specific REST endpoint)
  const sessionEventsUrl = (jsonlUrl !== undefined) ? null : (taskName
    ? (taskName.includes('/')
        ? `/api/tasks/by-name/${taskName}/session-events`
        : `/api/tasks/${encodeURIComponent(taskName)}/session-events`)
    : null);

  // Fetch full session events (for completed tasks, or when not running)
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (staticLines) return;
    if (!sessionEventsUrl || isRunning) {
      // Nothing to fetch: a run in progress streams its cards, and a surface
      // with its own stream (loops, workflow branches) has no session file.
      // Clearing loading only while running left a finished loop on
      // "Loading activity..." forever (BUILD-06).
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    fetch(sessionEventsUrl, { signal: controller.signal })
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then(data => {
        if (data?.events?.length > 0) {
          setCards(parseSessionEvents(data.events));
          setUsingJsonlStream(false);
        }
        setLoading(false);
      })
      .catch((err) => {
        if (err.name !== 'AbortError') setLoading(false);
      });

    return () => controller.abort();
  }, [sessionEventsUrl, isRunning, staticLines]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Auto-upgrade: refetch full session events when task completes
  useEffect(() => {
    if (staticLines) return;
    if (wasRunningRef.current && !isRunning && sessionEventsUrl) {
      wasRunningRef.current = false;
      // Small delay to let the server finalize the JSONL file
      const timeout = setTimeout(() => {
        fetch(sessionEventsUrl)
          .then(r => r.ok ? r.json() : null)
          .then(data => {
            if (data?.events?.length > 0) {
              setCards(parseSessionEvents(data.events));
              setUsingJsonlStream(false);
              streamParserRef.current.reset();
            }
          })
          .catch(() => {});
      }, 2000);
      return () => clearTimeout(timeout);
    }
    wasRunningRef.current = isRunning;
  }, [isRunning, sessionEventsUrl, staticLines]);

  // Process JSONL streaming events (primary real-time source)
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (staticLines) return;
    if (streamEvents.length === 0) return;
    if (jsonlConnected || streamEvents.length > 0) {
      setUsingJsonlStream(true);
      setLoading(false);
    }

    const parser = streamParserRef.current;
    const updatedCards = parser.processEvents(streamEvents);
    setCards([...updatedCards]);
  }, [streamEvents, jsonlConnected, staticLines]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Fallback: parse log lines if no JSONL stream and no session events
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (loading || usingJsonlStream || cards.length > 0) return;
    if (fallbackLines.length === 0) return;

    const parsed = mergeLogLines(fallbackLines);
    if (parsed.length > 0) {
      setCards(parsed);
    }
  }, [loading, fallbackLines, cards.length, usingJsonlStream]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Fallback: handle text log streaming when JSONL unavailable
  useEffect(() => {
    if (usingJsonlStream) return;
    if (streamLines.length <= prevStreamLenRef.current) {
      prevStreamLenRef.current = streamLines.length;
      return;
    }
    const newLines = streamLines.slice(prevStreamLenRef.current);
    prevStreamLenRef.current = streamLines.length;

    setCards(prev => {
      const updated = [...prev];
      for (const line of newLines) {
        const parsed = parseLogLine(line);
        if (!parsed) continue;

        if (parsed.action === 'start' && parsed.card) {
          const newCard: ActivityCard = {
            id: `stream-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            type: parsed.card.type || 'tool',
            title: parsed.card.title || 'Tool',
            summary: parsed.card.summary || '',
            details: parsed.card.details,
            timestamp: parsed.card.timestamp || new Date().toISOString(),
            status: 'running',
            toolName: parsed.card.toolName,
          };
          updated.push(newCard);
        } else if (parsed.action === 'finish') {
          for (let i = updated.length - 1; i >= 0; i--) {
            if (updated[i].status === 'running') {
              updated[i] = { ...updated[i], status: 'complete' };
              break;
            }
          }
        } else if (parsed.action === 'info' && parsed.card) {
          const newCard: ActivityCard = {
            id: `stream-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            type: parsed.card.type || 'system',
            title: parsed.card.title || 'Info',
            summary: parsed.card.summary || '',
            timestamp: parsed.card.timestamp || new Date().toISOString(),
            status: 'complete',
          };
          updated.push(newCard);
        }
      }

      return updated;
    });
  }, [streamLines, usingJsonlStream]);

  // Auto-expand: running cards + last N cards, but respect user toggles
  useEffect(() => {
    if (cards.length === 0) return;
    const toggled = userToggledIdsRef.current;
    setExpandedIds(prev => {
      const next = new Set(prev);
      // Always expand running cards (unless user collapsed them)
      for (const card of cards) {
        if (card.status === 'running' && !toggled.has(card.id)) {
          next.add(card.id);
        }
      }
      // Expand last N cards (unless user toggled them)
      const tail = cards.slice(-EXPANDED_COUNT);
      for (const card of tail) {
        if (!toggled.has(card.id)) {
          next.add(card.id);
        }
      }
      return next;
    });
  }, [cards]);

  // With reversed order, newest cards are at top -- no auto-scroll needed

  const toggleExpand = useCallback((id: string) => {
    userToggledIdsRef.current.add(id);
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const expandAll = useCallback(() => {
    userToggledIdsRef.current.clear();
    setExpandedIds(new Set(cards.map(c => c.id)));
  }, [cards]);

  const collapseAll = useCallback(() => {
    userToggledIdsRef.current.clear();
    setExpandedIds(new Set());
  }, []);

  if (loading) {
    return <div className="p-4 text-[var(--text-tertiary)]">Loading activity...</div>;
  }

  // If showing raw events, delegate to EnhancedLogViewer
  if (showRaw) {
    return (
      <div className="flex flex-col h-full">
        <div className="flex items-center justify-between px-4 py-2 border-b border-line shrink-0">
          <span className="text-mini text-[var(--text-tertiary)]">
            Raw Events View
          </span>
          <Button variant="ghost" size="sm" icon={LayoutGrid} onClick={() => setShowRaw(false)}>
            Activity Cards
          </Button>
        </div>
        <div className="flex-1 overflow-y-auto">
          <EnhancedLogViewer
            taskName={taskName}
            fallbackLines={[...fallbackLines, ...streamLines]}
            streamEvents={streamEvents}
          />
        </div>
      </div>
    );
  }

  // No data at all
  if (cards.length === 0 && fallbackLines.length === 0 && streamLines.length === 0) {
    return <div className="p-4 text-[var(--text-tertiary)]">No log entries yet</div>;
  }

  // If no cards could be parsed but we have raw lines, show them simply
  if (cards.length === 0) {
    const allLines = [...fallbackLines, ...streamLines];
    return (
      <div className="flex flex-col h-full">
        <div className="flex items-center justify-between px-4 py-2 border-b border-line shrink-0">
          <span className="text-mini text-[var(--text-tertiary)]">{allLines.length} lines</span>
        </div>
        <div className="flex-1 overflow-y-auto p-4 font-mono text-cap">
          {[...allLines].reverse().map((line, i) => {
            const originalIndex = allLines.length - 1 - i;
            return (
              <div key={originalIndex} className="py-0.5 text-fg-2 hover:text-fg transition-colors">
                <span className="text-[var(--text-tertiary)] mr-3 select-none inline-block w-10 text-right">{originalIndex + 1}</span>
                {line}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Toolbar */}
      {/* One line at 375 (TASKS-23): below sm the three actions are icons,
          their words kept for screen readers. */}
      <div className="flex items-center justify-between gap-2 px-4 max-sm:px-2 py-2 border-b border-line shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-mini text-[var(--text-tertiary)] whitespace-nowrap">
            {cards.length} {cards.length === 1 ? 'step' : 'steps'}
          </span>
          {isRunning && (
            <span className="text-micro px-1.5 py-0.5 rounded-full bg-ok/10 text-ok border border-ok/20 animate-pulse">
              Live
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <Button variant="ghost" size="sm" icon={ChevronsUpDown} onClick={expandAll} title="Expand all">
            <span className="max-sm:sr-only">Expand all</span>
          </Button>
          <Button variant="ghost" size="sm" icon={ChevronsDownUp} onClick={collapseAll} title="Collapse all">
            <span className="max-sm:sr-only">Collapse all</span>
          </Button>
          <Button variant="ghost" size="sm" icon={List} onClick={() => setShowRaw(true)} title="Raw events">
            <span className="max-sm:sr-only">Raw events</span>
          </Button>
        </div>
      </div>

      {/* Cards */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-3 space-y-2">
        {[...cards].reverse().map((card) => (
          <ActivityCardEntry
            key={card.id}
            card={card}
            isExpanded={expandedIds.has(card.id)}
            onToggle={() => toggleExpand(card.id)}
          />
        ))}
      </div>
    </div>
  );
}

// ---- Single Card Entry ----

interface ActivityCardEntryProps {
  card: ActivityCard;
  isExpanded: boolean;
  onToggle: () => void;
}

function cardIcon(category: CardCategory): React.ReactNode {
  const cls = 'w-3.5 h-3.5';
  switch (category) {
    case 'error':    return <AlertCircle className={`${cls} text-err`} />;
    case 'system':   return <Info className={`${cls} text-fg-muted`} />;
    case 'thinking': return <Brain className={`${cls} text-emerald-400`} />;
    case 'read':     return <FileText className={`${cls} text-yellow-400`} />;
    case 'write':    return <Pencil className={`${cls} text-orange-400`} />;
    case 'memory':   return <Brain className={`${cls} text-purple-400`} />;
    default:         return <Terminal className={`${cls} text-info`} />;
  }
}

function ActivityCardEntry({ card, isExpanded, onToggle }: ActivityCardEntryProps) {
  const [copied, setCopied] = useState(false);
  const category = getCardCategory(card);

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    const text = card.details || card.summary;
    navigator.clipboard.writeText(text).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const hasDetails = (card.details && card.details.length > 0) || !!card.structuredDetails;
  const isRunning = card.status === 'running';

  return (
    <div
      className={`rounded-md border border-line hover:bg-surface-2 transition-colors ${
        isRunning ? 'ring-1 ring-accent/30' : ''
      }`}
      style={isRunning ? {
        background: 'linear-gradient(90deg, transparent 25%, rgba(255,255,255,0.03) 50%, transparent 75%)',
        backgroundSize: '200% 100%',
        animation: 'shimmer 2s ease-in-out infinite',
      } : undefined}
    >
      <button
        type="button"
        aria-expanded={hasDetails ? isExpanded : undefined}
        className="w-full text-left flex items-center gap-2 px-3 py-2 coarse:min-h-11 cursor-pointer select-none"
        onClick={onToggle}
      >
        {hasDetails ? (
          isExpanded ? (
            <ChevronDown className="w-3 h-3 text-[var(--text-tertiary)] shrink-0" />
          ) : (
            <ChevronRight className="w-3 h-3 text-[var(--text-tertiary)] shrink-0" />
          )
        ) : (
          <span className="w-3 shrink-0" />
        )}
        {cardIcon(category)}
        <span className="text-cap font-medium text-fg shrink-0">
          {card.title}
        </span>
        {isRunning && (
          <span className="text-micro text-accent shrink-0 animate-pulse">
            running...
          </span>
        )}
        <span className="text-mini text-fg-2 truncate flex-1 ml-1">
          {card.summary}
        </span>
        {card.timestamp && (
          <span className="text-micro font-mono text-fg-muted shrink-0">
            {formatTimestamp(card.timestamp)}
          </span>
        )}
      </button>

      {isExpanded && hasDetails && (
        <div className="mx-3 mb-2 relative">
          <div className="absolute top-1 right-1 z-sticky">
            <IconButton icon={copied ? Check : Copy} label={copied ? 'Copied' : 'Copy'} size="sm" onClick={handleCopy} />
          </div>
          <StructuredCardContent card={card} />
        </div>
      )}
    </div>
  );
}

// ---- Structured card content renderer ----

function tryParseJson(str: string): object | null {
  const trimmed = str.trim();
  if ((!trimmed.startsWith('{') && !trimmed.startsWith('[')) || trimmed.length < 2) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function FormattedContent({ text, toolName, section }: { text: string; toolName?: string; section: 'input' | 'result' | 'reasoning' }) {
  // Bash input: show with $ prompt
  if (section === 'input' && toolName === 'bash') {
    const parsed = tryParseJson(text);
    const cmd = parsed && typeof parsed === 'object' && 'command' in parsed ? String((parsed as Record<string, unknown>).command) : text;
    return (
      <pre className="p-3 pr-8 coarse:pr-12 rounded bg-black/30 text-mini font-mono text-fg overflow-x-auto max-h-[200px] overflow-y-auto whitespace-pre-wrap break-words">
        <span className="text-[var(--text-tertiary)] select-none">$ </span>{cmd}
      </pre>
    );
  }

  // File path input (read/write/edit)
  if (section === 'input' && (toolName === 'read' || toolName === 'write' || toolName === 'edit')) {
    const parsed = tryParseJson(text);
    const filePath = parsed && typeof parsed === 'object' && 'path' in parsed ? String((parsed as Record<string, unknown>).path) : null;
    if (filePath) {
      return (
        <div className="p-3 pr-8 coarse:pr-12 rounded bg-black/30 text-mini overflow-x-auto max-h-[200px] overflow-y-auto">
          <span className="text-accent font-mono break-all">{filePath}</span>
          {text.length > filePath.length + 20 && (
            <pre className="mt-2 text-fg-2 font-mono whitespace-pre-wrap break-words">{text}</pre>
          )}
        </div>
      );
    }
  }

  // Reasoning: wrapped text, not monospace
  if (section === 'reasoning') {
    return (
      <div className="p-3 pr-8 coarse:pr-12 rounded bg-black/30 text-mini text-fg-2 overflow-y-auto max-h-[300px] leading-relaxed whitespace-pre-wrap break-words">
        {text}
      </div>
    );
  }

  // Try JSON pretty-print
  const parsed = tryParseJson(text);
  if (parsed) {
    return (
      <pre className="p-3 pr-8 coarse:pr-12 rounded bg-black/30 text-mini font-mono text-fg-2 overflow-x-auto max-h-[300px] overflow-y-auto whitespace-pre-wrap break-words">
        {JSON.stringify(parsed, null, 2)}
      </pre>
    );
  }

  // Default: plain pre
  return (
    <pre className="p-3 pr-8 coarse:pr-12 rounded bg-black/30 text-mini font-mono text-fg-2 overflow-x-auto max-h-[300px] overflow-y-auto whitespace-pre-wrap break-words">
      {text}
    </pre>
  );
}

function StructuredCardContent({ card }: { card: ActivityCard }) {
  const sd = card.structuredDetails;

  // Fallback: plain pre dump
  if (!sd) {
    return (
      <pre className="p-3 pr-8 coarse:pr-12 rounded bg-black/30 text-mini font-mono text-fg-2 overflow-x-auto max-h-[300px] overflow-y-auto whitespace-pre-wrap break-words">
        {card.details}
      </pre>
    );
  }

  // Thinking card
  if (sd.reasoning) {
    return <FormattedContent text={sd.reasoning} section="reasoning" />;
  }

  // Tool card with input/result
  return (
    <div className="rounded bg-black/30 overflow-hidden">
      {sd.input && (
        <div>
          <div className="px-3 pt-2 pb-1 text-micro font-semibold uppercase tracking-wider text-[var(--text-tertiary)]">Input</div>
          <FormattedContent text={sd.input} toolName={card.toolName} section="input" />
        </div>
      )}
      {sd.input && sd.result && (
        <div className="border-t border-line" />
      )}
      {sd.result && (
        <div>
          <div className="px-3 pt-2 pb-1 text-micro font-semibold uppercase tracking-wider text-[var(--text-tertiary)]">Result</div>
          <FormattedContent text={sd.result} toolName={card.toolName} section="result" />
        </div>
      )}
    </div>
  );
}

function formatTimestamp(ts: string): string {
  try {
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('en-US', { hour12: false });
  } catch {
    return '';
  }
}
