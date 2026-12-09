import { Sparkles, AlertTriangle, Copy, Download, Save } from 'lucide-react';
import type { CouncilVerdict, LiveStatus } from '../../lib/types';
import { Button } from '../ui/Button';

/** Minimal renderer for the verdict markdown (## headings, - bullets, **bold**). */
function renderMarkdown(md: string) {
  const lines = md.split('\n');
  const out: React.ReactNode[] = [];
  let bullets: string[] = [];
  const flush = (key: string) => {
    if (bullets.length) {
      out.push(
        <ul key={key} className="list-disc pl-4 my-1.5 space-y-1">
          {bullets.map((b, i) => <li key={i} className="text-cap text-fg-2 leading-snug">{inline(b)}</li>)}
        </ul>,
      );
      bullets = [];
    }
  };
  const inline = (s: string) => {
    const parts = s.split(/(\*\*[^*]+\*\*)/g);
    return parts.map((p, i) => p.startsWith('**') && p.endsWith('**')
      ? <strong key={i} className="text-fg font-semibold">{p.slice(2, -2)}</strong>
      : <span key={i}>{p}</span>);
  };
  lines.forEach((raw, idx) => {
    const line = raw.trim();
    if (!line) { flush(`f${idx}`); return; }
    if (line.startsWith('## ')) {
      flush(`f${idx}`);
      out.push(<div key={idx} className="text-body font-semibold text-fg mt-3 mb-1.5">{line.slice(3)}</div>);
    } else if (line.startsWith('- ') || line.startsWith('* ')) {
      bullets.push(line.slice(2));
    } else {
      flush(`f${idx}`);
      out.push(<p key={idx} className="text-body text-fg-2 leading-relaxed my-1">{inline(line)}</p>);
    }
  });
  flush('end');
  return out;
}

function verdictBody(verdict: CouncilVerdict | null, verdictError: string | null, building: boolean): React.ReactNode {
  if (verdictError) {
    return (
      <div className="flex gap-2.5 text-cap text-fg bg-surface border border-line rounded-xl px-3 py-2.5">
        <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5 text-err" />
        <span>The verdict could not be synthesized, but the deliberation is intact: {verdictError}</span>
      </div>
    );
  }
  if (verdict) return <div>{renderMarkdown(verdict.markdown)}</div>;
  if (building) return <p className="text-cap text-fg-muted">The verdict builds once the panel finishes.</p>;
  return <p className="text-cap text-fg-muted">No verdict yet. Start the council to deliberate.</p>;
}

export function VerdictRail({ verdict, status, verdictError, onCopy, onSaveToMemory, onDownload, savingToMemory }: {
  verdict: CouncilVerdict | null;
  status: LiveStatus;
  verdictError: string | null;
  onCopy?: () => void;
  onSaveToMemory?: () => void;
  onDownload?: () => void;
  savingToMemory?: boolean;
}) {
  const building = status === 'deliberating';
  let phase = '';
  if (building) phase = 'building';
  else if (verdict) phase = 'final';
  return (
    <aside className="w-full lg:w-[316px] flex-shrink-0 border-t lg:border-t-0 lg:border-l border-line bg-surface-2 flex flex-col lg:overflow-y-auto">
      <div className="px-4 py-3 border-b border-line flex items-center gap-2">
        <span className="text-body font-semibold text-fg flex items-center gap-2">
          <Sparkles className="w-3.5 h-3.5 text-fg-muted" />Verdict
        </span>
        <span className="ml-auto text-micro font-mono text-fg-muted">{phase}</span>
      </div>
      <div className="flex-1 px-4 py-3">
        {verdictBody(verdict, verdictError, building)}
      </div>
      {verdict && (
        <div className="px-4 py-3 space-y-2 border-t border-line">
          <div className="flex gap-2">
            <Button size="sm" icon={Copy} onClick={onCopy} className="flex-1">Copy</Button>
            <Button size="sm" icon={Download} onClick={onDownload} className="flex-1">Download .md</Button>
          </div>
          <Button size="sm" icon={Save} onClick={onSaveToMemory} disabled={savingToMemory} fullWidth>
            {savingToMemory ? 'Saving...' : 'Save to memory'}
          </Button>
        </div>
      )}
    </aside>
  );
}
