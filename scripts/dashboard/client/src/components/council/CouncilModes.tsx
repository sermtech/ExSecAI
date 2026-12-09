import { Check } from 'lucide-react';
import type { CouncilMessage, CouncilSeat, CouncilMode } from '../../lib/types';
import MarkdownView from '../markdown/MarkdownView';
import { stripMarkdown } from '../../lib/format';
import { Avatar, ToolPill, BackendPill } from './council-ui';

export interface ModeProps {
  messages: CouncilMessage[];
  streaming: Record<string, string>;
  speakingId: string | null;
  panel: CouncilSeat[];
  colors: Record<string, string>;
}

function roundsOf(messages: CouncilMessage[]): number[] {
  return [...new Set(messages.map(m => m.round))].sort((a, b) => a - b);
}
const colorOf = (c: Record<string, string>, id: string) => c[id] || 'var(--accent-primary)';

/**
 * A seat's words. Seats answer in markdown, so they render through the shared
 * `MarkdownView` (BUILD-32: `**bold**` showed as asterisks); a reply still being
 * written draws its typing caret after the last block (`caret`).
 */
function MessageText({ text, live = false, className = '' }: { text: string; live?: boolean; className?: string }) {
  return <MarkdownView caret={live} className={`break-words ${className}`}>{text}</MarkdownView>;
}

function RoundDivider({ round, note }: { round: number; note?: string }) {
  return (
    <div className="flex items-center gap-3 my-4 text-cap font-medium text-fg-muted">
      <span className="flex-1 h-px bg-line" />
      <span>{note ? `Round ${round} · ${note}` : `Round ${round}`}</span>
      <span className="flex-1 h-px bg-line" />
    </div>
  );
}

function MsgBlock({ m, color, streaming }: { m: CouncilMessage; color: string; streaming?: string }) {
  if (m.speaker === 'user') {
    return (
      <div className="rounded-xl px-3.5 py-2.5 mb-4 text-body text-fg bg-surface-2 border border-line">
        <div className="text-cap font-semibold text-accent mb-1">{m.label || 'You'}</div>
        {m.content}
      </div>
    );
  }
  const live = streaming !== undefined;
  return (
    <div className="flex gap-3 mb-4">
      <Avatar label={m.label} color={color} size={31} speaking={live} />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-0.5">
          <span className="text-body font-semibold" style={{ color }}>{m.label}</span>
          {live
            ? <span className="ml-auto text-micro font-medium text-fg-muted">typing</span>
            : <Check className="ml-auto w-3.5 h-3.5 text-fg-muted" aria-label="Done" />}
        </div>
        <MessageText text={live ? streaming : m.content} live={live} className="text-fg-2" />
      </div>
    </div>
  );
}

function LiveBlock({ seat, text, color }: { seat: CouncilSeat; text: string; color: string }) {
  return <MsgBlock m={{ id: 'live', speaker: seat.id, label: seat.label, round: 0, content: '', ts: '' }} color={color} streaming={text} />;
}

function Transcript({ messages, streaming, speakingId, panel, colors }: ModeProps) {
  const seatById = Object.fromEntries(panel.map(s => [s.id, s]));
  const rounds = roundsOf(messages.filter(m => m.round > 0));
  return (
    <div className="max-w-[680px] mx-auto px-6 py-5">
      {rounds.map(r => (
        <div key={r}>
          <RoundDivider round={r} note={r === 1 ? 'independent takes' : undefined} />
          {messages.filter(m => m.round === r).map(m => (
            <MsgBlock key={m.id} m={m} color={colorOf(colors, m.speaker)} />
          ))}
        </div>
      ))}
      {speakingId && streaming[speakingId] !== undefined && seatById[speakingId] && (
        <LiveBlock seat={seatById[speakingId]} text={streaming[speakingId]} color={colorOf(colors, speakingId)} />
      )}
      {messages.length === 0 && !speakingId && (
        <p className="text-center text-sm text-fg-muted py-10">The deliberation will stream here.</p>
      )}
    </div>
  );
}

function Stage({ messages, streaming, speakingId, panel, colors }: ModeProps) {
  const last = messages[messages.length - 1];
  const activeId = speakingId || last?.speaker || panel[0]?.id;
  const activeSeat = panel.find(s => s.id === activeId);
  const activeText = (speakingId && streaming[speakingId]) || messages.filter(m => m.speaker === activeId).slice(-1)[0]?.content || '';
  const lastBySeat = (id: string) => messages.filter(m => m.speaker === id).slice(-1)[0]?.content;
  return (
    <div className="max-w-[720px] mx-auto px-6 py-6">
      {activeSeat && (
        <div className="glass rounded-2xl p-6 border border-line">
          <div className="flex items-center gap-3 mb-3.5">
            <Avatar label={activeSeat.label} color={colorOf(colors, activeSeat.id)} size={46} speaking={!!speakingId} />
            <div>
              <div className="text-lg font-semibold" style={{ color: colorOf(colors, activeSeat.id) }}>{activeSeat.label}</div>
              <div className="text-xs text-fg-muted">round {last?.round || 1}</div>
            </div>
          </div>
          <MessageText text={activeText} live={!!speakingId} className="text-fg" />
        </div>
      )}
      <div className="mt-5">
        <div className="text-cap font-medium text-fg-muted mb-2.5">The bench</div>
        <div className="flex gap-2.5 flex-wrap">
          {panel.filter(s => s.id !== activeId).map(s => (
            <div key={s.id} className="flex-1 min-w-[200px] bg-surface border border-line rounded-xl px-3 py-2.5">
              <div className="flex items-center gap-2 mb-1.5">
                <Avatar label={s.label} color={colorOf(colors, s.id)} size={22} />
                <span className="text-xs font-semibold" style={{ color: colorOf(colors, s.id) }}>{s.label}</span>
              </div>
              {/* A two-line preview: the words without their markdown marks. */}
              <div className="text-mini text-fg-2 line-clamp-2">{stripMarkdown(lastBySeat(s.id) ?? '') || 'waiting...'}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Columns({ messages, streaming, speakingId, panel, colors }: ModeProps) {
  return (
    <div className="grid h-full" style={{ gridTemplateColumns: `repeat(${Math.max(panel.length, 1)}, minmax(0,1fr))` }}>
      {panel.map(s => (
        <div key={s.id} className="border-r border-line last:border-r-0 flex flex-col min-w-0">
          <div className="flex items-center gap-2 px-3.5 py-2.5 border-b border-line sticky top-0 bg-surface-2 backdrop-blur">
            <Avatar label={s.label} color={colorOf(colors, s.id)} size={24} />
            <span className="text-cap font-semibold" style={{ color: colorOf(colors, s.id) }}>{s.label}</span>
            {speakingId === s.id && <span className="ml-auto text-micro font-medium text-fg-muted">typing</span>}
          </div>
          <div className="px-3.5 py-3 overflow-y-auto flex flex-col gap-3">
            {messages.filter(m => m.speaker === s.id).map(m => (
              <div key={m.id} className="text-cap leading-relaxed text-fg-2">
                <div className="text-micro text-fg-muted mb-1">Round <span className="font-mono tabular-nums">{m.round}</span></div>
                <MessageText text={m.content} />
              </div>
            ))}
            {speakingId === s.id && streaming[s.id] !== undefined && (
              <MessageText text={streaming[s.id]} live className="text-fg-2" />
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function Focus({ messages, streaming, speakingId, panel, colors }: ModeProps) {
  const seatById = Object.fromEntries(panel.map(s => [s.id, s]));
  return (
    <div className="max-w-[600px] mx-auto px-6 py-9">
      {messages.filter(m => m.round > 0).map(m => (
        <div key={m.id} className="mb-7">
          <div className="text-body font-semibold mb-1.5" style={{ color: colorOf(colors, m.speaker) }}>{m.label}</div>
          <MessageText text={m.content} className="text-fg-2" />
        </div>
      ))}
      {speakingId && streaming[speakingId] !== undefined && seatById[speakingId] && (
        <div className="mb-7">
          <div className="text-body font-semibold mb-1.5" style={{ color: colorOf(colors, speakingId) }}>{seatById[speakingId].label}</div>
          <MessageText text={streaming[speakingId]} live className="text-fg" />
        </div>
      )}
    </div>
  );
}

function Split({ messages, panel, colors }: ModeProps) {
  const head = panel[0];
  const sides = panel.slice(1);
  const lastBySeat = (id: string) => messages.filter(m => m.speaker === id);
  return (
    <div className="max-w-[860px] mx-auto px-6 py-5">
      {head && (
        <div className="glass rounded-xl p-3.5 border border-line mb-4 flex gap-3">
          <Avatar label={head.label} color={colorOf(colors, head.id)} size={34} />
          <div>
            <div className="text-sm font-semibold" style={{ color: colorOf(colors, head.id) }}>{head.label}</div>
            {lastBySeat(head.id).slice(-1)[0]?.content
              ? <MessageText text={lastBySeat(head.id).slice(-1)[0].content} className="text-fg-2" />
              : <div className="text-body text-fg-2">framing the question...</div>}
          </div>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        {sides.map((s) => (
          <div key={s.id} className="flex flex-col gap-2">
            <div className="flex items-center gap-2 pb-1.5 border-b border-line">
              <Avatar label={s.label} color={colorOf(colors, s.id)} size={24} />
              <span className="text-body font-semibold" style={{ color: colorOf(colors, s.id) }}>{s.label}</span>
            </div>
            {lastBySeat(s.id).map(m => (
              <div key={m.id} className="rounded-xl px-3.5 py-2.5 text-body leading-relaxed text-fg-2"
                style={{ background: `color-mix(in srgb, ${colorOf(colors, s.id)} 6.3%, transparent)`, border: `1px solid color-mix(in srgb, ${colorOf(colors, s.id)} 15.7%, transparent)` }}>
                <MessageText text={m.content} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function Threaded({ messages, colors }: ModeProps) {
  return (
    <div className="max-w-[700px] mx-auto px-6 py-5">
      {messages.filter(m => m.round > 0).map((m, idx) => (
        <div key={m.id} className="relative pl-5 mb-3.5" style={{ marginLeft: Math.min(idx, 6) * 14 }}>
          <span className="absolute left-0 top-1.5 bottom-0 w-px bg-line" />
          <div className="flex gap-2.5">
            <Avatar label={m.label} color={colorOf(colors, m.speaker)} size={24} />
            <div className="flex-1">
              <div className="flex items-center gap-2 mb-0.5">
                <span className="text-cap font-semibold" style={{ color: colorOf(colors, m.speaker) }}>{m.label}</span>
                {idx > 0 && <span className="text-micro text-fg-muted">round {m.round}</span>}
              </div>
              <MessageText text={m.content} className="text-fg-2" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function Timeline({ messages, colors, currentRound }: ModeProps & { currentRound: number }) {
  const rounds = roundsOf(messages.filter(m => m.round > 0));
  return (
    <div className="px-6 py-5 h-full">
      <div className="flex gap-3.5 overflow-x-auto h-full pb-3">
        {(rounds.length ? rounds : [1]).map(r => (
          <div key={r} className="flex-none w-[300px] flex flex-col">
            <div className="flex justify-between text-cap font-medium text-fg-muted px-1 py-2 border-b border-line mb-3">
              <span>Round <span className="font-mono tabular-nums">{r}</span></span>{r === currentRound && <span className="text-accent">now</span>}
            </div>
            {messages.filter(m => m.round === r).map(m => (
              <div key={m.id} className="bg-surface border border-line rounded-xl px-3 py-2.5 mb-2.5">
                <div className="flex items-center gap-2 mb-1.5">
                  <Avatar label={m.label} color={colorOf(colors, m.speaker)} size={22} />
                  <span className="text-xs font-semibold" style={{ color: colorOf(colors, m.speaker) }}>{m.label}</span>
                </div>
                <MessageText text={m.content} className="text-fg-2" />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function Briefing({ messages, panel, colors }: ModeProps) {
  const latest = (id: string) => messages.filter(m => m.speaker === id).slice(-1)[0]?.content;
  return (
    <div className="max-w-[680px] mx-auto px-6 py-6">
      <h2 className="text-body font-semibold text-fg mb-3">Positions</h2>
      {panel.map(s => (
        <div key={s.id} className="flex gap-3 mb-3">
          <Avatar label={s.label} color={colorOf(colors, s.id)} size={26} />
          <div>
            <div className="text-cap font-semibold" style={{ color: colorOf(colors, s.id) }}>{s.label}</div>
            {latest(s.id)
              ? <MessageText text={latest(s.id) as string} className="text-fg-2" />
              : <div className="text-body text-fg-2 leading-relaxed">has not spoken yet.</div>}
          </div>
        </div>
      ))}
    </div>
  );
}

/** Idle preview of an un-started council: who is in the room and what they are. */
export function PanelPreview({ panel, colors }: { panel: CouncilSeat[]; colors: Record<string, string> }) {
  return (
    <div className="max-w-[680px] mx-auto px-6 py-8">
      <div className="text-body font-semibold text-fg mb-4">
        Meet the panel · {panel.length} {panel.length === 1 ? 'seat' : 'seats'}
      </div>
      <div className="flex flex-col gap-3">
        {panel.map(s => (
          <div key={s.id} className="flex gap-3 bg-surface border border-line rounded-xl px-3.5 py-3">
            <Avatar label={s.label} color={colorOf(colors, s.id)} size={34} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 mb-1 flex-wrap">
                <span className="text-body font-semibold" style={{ color: colorOf(colors, s.id) }}>{s.label}</span>
                <BackendPill backend={s.backend} model={s.model} className="text-micro px-1.5 py-0.5" />
                <ToolPill tools={s.tools} />
              </div>
              <div className="text-cap text-fg-2 leading-relaxed line-clamp-3">{s.persona}</div>
            </div>
          </div>
        ))}
      </div>
      <p className="text-center text-cap text-fg-muted mt-6">Press Start to open the floor.</p>
    </div>
  );
}

export function DeliberationBody({ mode, currentRound, ...props }: ModeProps & { mode: CouncilMode; currentRound: number }) {
  switch (mode) {
    case 'stage': return <Stage {...props} />;
    case 'columns': return <Columns {...props} />;
    case 'focus': return <Focus {...props} />;
    case 'split': return <Split {...props} />;
    case 'threaded': return <Threaded {...props} />;
    case 'timeline': return <Timeline {...props} currentRound={currentRound} />;
    case 'briefing': return <Briefing {...props} />;
    case 'transcript':
    default: return <Transcript {...props} />;
  }
}
