import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Loader2, Check, CheckCircle2, AlertCircle, Brain } from 'lucide-react';
import type { ActivityCapabilities, ActivityItem, ActivityRecord, ThinkingItem, ToolItem } from '../../lib/agent-activity-types';
import { toolKindOf, toolInputSummary, type ToolKind } from '../../lib/tool-renderers';
import { formatToolDuration } from '../../lib/chat-utils';

const OUTPUT_PREVIEW_CHARS = 2048;

/** Ticks once a second only while `active`, so nothing re-renders on an idle/finished record. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** Only tool items carry a timestamp; thinking items do not. */
function earliestToolStart(items: ActivityItem[]): number | null {
  let min: number | null = null;
  for (const item of items) {
    if (item.kind === 'tool' && (min === null || item.startedAt < min)) min = item.startedAt;
  }
  return min;
}

/** The last tool end, or null while any tool has none (still running, or never closed). */
function latestToolEnd(items: ActivityItem[]): number | null {
  let max: number | null = null;
  for (const item of items) {
    if (item.kind !== 'tool') continue;
    if (item.endedAt == null) return null;
    if (max === null || item.endedAt > max) max = item.endedAt;
  }
  return max;
}

/** "Thought . 2 tools . 0:12" (calm redesign): a middle dot between the parts. */
const SUMMARY_SEPARATOR = ' \u00b7 ';

function buildSummary(record: ActivityRecord, live: boolean, now: number): string {
  const toolCount = record.items.filter((item) => item.kind === 'tool').length;
  const parts = [live ? 'Thinking' : 'Thought'];
  if (toolCount > 0) parts.push(`${toolCount} tool${toolCount === 1 ? '' : 's'}`);
  const start = earliestToolStart(record.items);
  if (live) {
    if (start !== null) parts.push(formatElapsed(now - start));
  } else {
    // A finished run names its tool time, first start to last end; a run
    // under a second says nothing rather than "0:00".
    const end = latestToolEnd(record.items);
    if (start !== null && end !== null && end - start >= 1000) parts.push(formatElapsed(end - start));
  }
  return parts.join(SUMMARY_SEPARATOR);
}

function extractString(input: unknown, keys: string[]): string | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const record = input as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string') return value;
  }
  return undefined;
}

function prettyJson(input: unknown): string {
  try {
    const json = JSON.stringify(input, null, 2);
    return typeof json === 'string' ? json : String(input);
  } catch {
    return String(input);
  }
}

function FullToolInput({ kind, input }: { kind: ToolKind; input: unknown }) {
  if (kind === 'shell') {
    const command = extractString(input, ['command', 'cmd']) ?? prettyJson(input);
    return <pre className="agent-activity-code text-mini whitespace-pre-wrap break-all">{command}</pre>;
  }

  if (kind === 'file-write') {
    const path = extractString(input, ['path', 'file_path', 'filePath']);
    const content = extractString(input, ['content', 'text']);
    return (
      <div className="space-y-1">
        {path && <div className="text-fg-muted">Path: {path}</div>}
        <pre className="agent-activity-code text-mini whitespace-pre-wrap break-all">{content ?? prettyJson(input)}</pre>
      </div>
    );
  }

  if (kind === 'file-edit') {
    const path = extractString(input, ['path', 'file_path', 'filePath']);
    const oldText = extractString(input, ['old_string', 'oldText', 'old']);
    const newText = extractString(input, ['new_string', 'newText', 'new']);
    if (oldText === undefined && newText === undefined) {
      return (
        <div className="space-y-1">
          {path && <div className="text-fg-muted">Path: {path}</div>}
          <pre className="agent-activity-code text-mini whitespace-pre-wrap break-all">{prettyJson(input)}</pre>
        </div>
      );
    }
    return (
      <div className="space-y-1">
        {path && <div className="text-fg-muted">Path: {path}</div>}
        {oldText !== undefined && (
          <div>
            <div className="text-mini text-fg-muted">Old</div>
            <pre className="agent-activity-code text-mini whitespace-pre-wrap break-all">{oldText}</pre>
          </div>
        )}
        {newText !== undefined && (
          <div>
            <div className="text-mini text-fg-muted">New</div>
            <pre className="agent-activity-code text-mini whitespace-pre-wrap break-all">{newText}</pre>
          </div>
        )}
      </div>
    );
  }

  return <pre className="agent-activity-code text-mini whitespace-pre-wrap break-all">{prettyJson(input)}</pre>;
}

function ThinkingBlock({ item, harness }: { item: ThinkingItem; harness: string }) {
  if (item.redacted) {
    const tokensPart = item.tokens != null ? ` (~${item.tokens} tokens)` : '';
    return (
      <div className="border-t border-line px-3 text-xs text-fg-muted py-1.5">
        {`Thinking${tokensPart} -- text not exposed by ${harness}`}
      </div>
    );
  }

  return (
    <div className="border-t border-line px-3 py-1.5">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-fg-2">
        <span>Thinking</span>
        {item.open && <Loader2 className="w-3 h-3 animate-spin text-fg-muted" />}
      </div>
      <pre className="agent-activity-code max-h-48 overflow-y-auto whitespace-pre-wrap text-mini">{item.text}</pre>
    </div>
  );
}

function ToolOutput({ stepId, output }: { stepId: string; output: string }) {
  const [expanded, setExpanded] = useState(false);
  const isLong = output.length > OUTPUT_PREVIEW_CHARS;
  const shown = expanded || !isLong ? output : output.slice(0, OUTPUT_PREVIEW_CHARS);

  return (
    <div>
      <pre
        data-testid={`tool-output-${stepId}`}
        className="agent-activity-code max-h-48 overflow-y-auto whitespace-pre-wrap text-mini"
      >
        {shown}
      </pre>
      {isLong && !expanded && (
        <button
          type="button"
          className="text-xs text-accent hover:underline mt-1 coarse:min-h-11"
          onClick={() => setExpanded(true)}
        >
          show all
        </button>
      )}
    </div>
  );
}

function ToolRow({
  item,
  harness,
  reported,
  now,
}: {
  item: ToolItem;
  harness: string;
  reported: ActivityCapabilities;
  now: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const kind = toolKindOf(item.tool);
  const inputSummary = toolInputSummary(kind, item.input);

  const duration =
    item.status === 'running'
      ? (() => {
          const elapsedSec = Math.floor((now - item.startedAt) / 1000);
          return elapsedSec >= 2 ? `${elapsedSec}s` : null;
        })()
      : formatToolDuration(item.startedAt, item.endedAt);

  return (
    <div className="border-t border-line">
      {/* Status icon + mono tool name + muted summary + mono time (calm
          redesign): state is the icon's shape and its label, never colour alone. */}
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center gap-2.5 px-3 py-1.5 coarse:min-h-11 text-xs text-left hover:bg-surface-2"
      >
        <span className="shrink-0 w-3.5 flex items-center justify-center" data-status={item.status}>
          {item.status === 'running' && <Loader2 aria-label="running" className="w-3.5 h-3.5 animate-spin text-fg-muted" />}
          {item.status === 'done' && <CheckCircle2 aria-label="done" className="w-3.5 h-3.5 text-ok" />}
          {item.status === 'error' && <AlertCircle aria-label="failed" className="w-3.5 h-3.5 text-err" />}
        </span>
        <span className="shrink-0 font-mono text-fg-2">{item.tool}</span>
        {inputSummary && <span className="text-fg-muted truncate min-w-0">{inputSummary}</span>}
        <span className="shrink-0 ml-auto flex items-center gap-2">
          {duration && <span className="font-mono text-fg-muted tabular-nums">{duration}</span>}
          {expanded ? <ChevronDown className="w-3 h-3 text-fg-muted" /> : <ChevronRight className="w-3 h-3 text-fg-muted" />}
        </span>
      </button>
      {expanded && (
        <div className="pl-9 pr-3 pb-2.5 space-y-2">
          <div>
            <div className="text-mini text-fg-muted mb-0.5">Input</div>
            <FullToolInput kind={kind} input={item.input} />
            {item.truncated?.input != null && (
              <div className="text-mini text-fg-muted mt-0.5">
                {item.truncated.input} characters not shown (size limit)
              </div>
            )}
          </div>
          <div>
            <div className="text-mini text-fg-muted mb-0.5">
              {item.status === 'running' ? 'Output (live)' : 'Output'}
            </div>
            {item.outputOmitted ? (
              <div className="text-xs text-fg-muted">output not saved -- Settings &gt; Chat activity</div>
            ) : item.output != null ? (
              <>
                <ToolOutput stepId={item.stepId} output={item.output} />
                {item.truncated?.output != null && (
                  <div className="text-mini text-fg-muted mt-0.5">
                    {item.truncated.output} characters not shown (size limit)
                  </div>
                )}
              </>
            ) : reported.toolOutput === false ? (
              <div className="text-xs text-fg-muted">{harness} does not report tool output</div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

export interface AgentActivityProps {
  record: ActivityRecord | null;
  live: boolean;
  defaultOpen?: boolean;
}

export default function AgentActivity({ record, live, defaultOpen = false }: AgentActivityProps) {
  const [open, setOpen] = useState(defaultOpen);
  const now = useNow(live);
  // Opening the card by hand brings it into view (CHAT-23): the last card in
  // a transcript sits just above the composer, so its rows opened out of
  // sight. Only a user's open -- a card that starts open never moves the page.
  const cardRef = useRef<HTMLDivElement>(null);
  const openedByUser = useRef(false);
  useEffect(() => {
    if (!open || !openedByUser.current) return;
    openedByUser.current = false;
    cardRef.current?.scrollIntoView({ block: 'nearest' });
  }, [open]);

  if (!record || (record.items.length === 0 && !live)) return null;

  const hasRunningTool = record.items.some((item) => item.kind === 'tool' && item.status === 'running');
  const summary = buildSummary(record, live, now);

  return (
    // One quiet card (calm redesign): a hairline box, the summary as its
    // header row, each tool a hairline-separated row inside it.
    <div ref={cardRef} className="mt-3 rounded-lg border border-line overflow-hidden" data-testid="agent-activity" data-live={live ? 'true' : 'false'}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => { openedByUser.current = !open; setOpen((v) => !v); }}
        className="w-full flex items-center gap-2 px-3 py-1.5 min-h-8 coarse:min-h-11 text-xs text-fg-2 text-left hover:bg-surface-2"
      >
        {live
          ? (hasRunningTool ? <Loader2 className="w-3.5 h-3.5 animate-spin text-fg-muted" /> : <Brain className="w-3.5 h-3.5 text-fg-muted" />)
          : <Check className="w-3.5 h-3.5 text-fg-muted" />}
        <span className="tabular-nums">{summary}</span>
        {open ? <ChevronDown className="w-3.5 h-3.5 ml-auto text-fg-muted" /> : <ChevronRight className="w-3.5 h-3.5 ml-auto text-fg-muted" />}
      </button>
      {open && (
        <div>
          {record.reported.thinking === 'none' && (
            <div className="border-t border-line px-3 text-xs text-fg-muted py-1.5">
              Thinking is not reported by {record.harness}
            </div>
          )}
          {record.items.map((item, index) =>
            item.kind === 'thinking' ? (
              <ThinkingBlock key={`thinking-${index}`} item={item} harness={record.harness} />
            ) : (
              <ToolRow key={item.stepId} item={item} harness={record.harness} reported={record.reported} now={now} />
            )
          )}
        </div>
      )}
    </div>
  );
}
