import { useMemo, useEffect, useRef } from 'react';
import { Users, ListChecks, ClipboardCheck, Save, Lightbulb, X, Loader2, CheckCircle2, AlertCircle, Circle, CircleSlash } from 'lucide-react';
import { TOUCH_HIT } from './touch';
import type { ChatFactoryStage, FactoryStageStatus } from '../../lib/types';

const STAGE_ICONS: Record<string, typeof Users> = {
  multiagent: Users,
  planning: ListChecks,
  evaluation: ClipboardCheck,
  checkpoint: Save,
  skill_extraction: Lightbulb,
};

const STAGE_LABELS: Record<string, string> = {
  multiagent: 'Multi-Agent',
  planning: 'Planning',
  evaluation: 'Evaluation',
  checkpoint: 'Checkpoint',
  skill_extraction: 'Skill Extract',
};

// Calm redesign: every stage is the same quiet chip; its state is a small
// icon in a status colour plus the word (for a screen reader and the tooltip),
// never a tinted fill. Only a running stage moves.
const STATUS_MARK: Record<FactoryStageStatus, { icon: typeof Users; tone: string; word: string }> = {
  pending: { icon: Circle, tone: 'text-fg-muted', word: 'pending' },
  running: { icon: Loader2, tone: 'text-info animate-spin', word: 'running' },
  done: { icon: CheckCircle2, tone: 'text-ok', word: 'done' },
  skipped: { icon: CircleSlash, tone: 'text-fg-muted', word: 'skipped' },
  failed: { icon: AlertCircle, tone: 'text-err', word: 'failed' },
};

interface Props {
  stages: ChatFactoryStage[];
  isRunning: boolean;
  onSkip: () => void;
}

export default function ChatFactoryIndicator({ stages, isRunning, onSkip }: Props) {
  const hideTimerFired = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // Auto-hide 2s after pipeline completes via DOM (avoids setState-in-effect)
  useEffect(() => {
    if (isRunning) {
      hideTimerFired.current = false;
      if (containerRef.current) containerRef.current.style.display = '';
      return;
    }
    if (stages.length > 0 && !hideTimerFired.current) {
      const timer = setTimeout(() => {
        hideTimerFired.current = true;
        if (containerRef.current) containerRef.current.style.display = 'none';
      }, 2000);
      return () => clearTimeout(timer);
    }
  }, [isRunning, stages.length]);

  // Derive visibility without state: visible when running or stages exist and not yet hidden
  const shouldRender = useMemo(() => stages.length > 0, [stages.length]);

  if (!shouldRender) return null;

  return (
    <div ref={containerRef} className="px-4 py-1.5 border-b border-line bg-surface">
      <div className="flex items-center gap-1.5 overflow-x-auto">
        {stages.map((s, i) => {
          const Icon = STAGE_ICONS[s.stage] || ListChecks;
          const label = STAGE_LABELS[s.stage] || s.stage;
          return (
            <div key={s.stage} className="flex items-center gap-1 shrink-0">
              {i > 0 && <div className="w-3 h-px bg-line" />}
              <div
                className={`flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-line text-mini font-medium ${
                  s.status === 'skipped' || s.status === 'pending' ? 'text-fg-muted' : 'text-fg-2'
                }`}
                title={`${label}: ${STATUS_MARK[s.status].word}${s.detail ? ` -- ${s.detail}` : ''}`}
              >
                {(() => { const Mark = STATUS_MARK[s.status].icon; return <Mark aria-hidden="true" className={`w-3 h-3 shrink-0 ${STATUS_MARK[s.status].tone}`} />; })()}
                <Icon className="w-3 h-3" aria-hidden="true" />
                <span>{label}</span>
                <span className="sr-only">{STATUS_MARK[s.status].word}</span>
              </div>
            </div>
          );
        })}

        {isRunning && (
          <button
            onClick={onSkip}
            className={`${TOUCH_HIT} ml-auto shrink-0 flex items-center gap-1 px-1.5 py-0.5 rounded text-mini font-medium text-fg-muted hover:text-fg-2 hover:bg-surface-2 transition-colors active:opacity-70`}
            title="Skip remaining factory stages"
          >
            <X className="w-3 h-3" />
            Skip
          </button>
        )}
      </div>
    </div>
  );
}
