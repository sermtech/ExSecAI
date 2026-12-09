import { useState } from 'react';
import { AlertTriangle, CheckCircle, XCircle, HelpCircle, SkipForward, Trash2 } from 'lucide-react';
import { useRalphLoop } from '../../hooks/useRalphLoops';
import { skipCriticNextIter, clearStuckCritic } from '../../lib/api/ralph';
import type { GanCriticState } from '../../lib/types';
import { Button } from '../ui/Button';

// ---------------------------------------------------------------------------
// Severity color helpers
// ---------------------------------------------------------------------------
// A word in a status colour, weight for the worst (calm redesign: no
// UPPERCASE bracket tags, no palette colours).
const SEVERITY_COLOR: Record<string, string> = {
  critical: 'text-err font-semibold',
  high: 'text-err',
  medium: 'text-warn',
  low: 'text-fg-muted',
};

// ---------------------------------------------------------------------------
// Verdict icon
// ---------------------------------------------------------------------------
function VerdictIcon({ verdict }: { verdict: string | null }) {
  if (verdict === 'passed') return <CheckCircle className="w-4 h-4 text-ok shrink-0" aria-label="Passed" />;
  if (verdict === 'failed') return <XCircle className="w-4 h-4 text-err shrink-0" aria-label="Failed" />;
  if (verdict === 'uncertain') return <HelpCircle className="w-4 h-4 text-warn shrink-0" aria-label="Uncertain" />;
  return null;
}

// ---------------------------------------------------------------------------
// Critic state card
// ---------------------------------------------------------------------------
function CriticStateCard({ criticState }: { criticState: GanCriticState }) {
  if (!criticState.lastStoryId && !criticState.stuckCritic) {
    return (
      <div className="text-center text-fg-muted text-body py-6">
        No critic results yet. Run the loop to see evaluations here.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Last verdict row */}
      {criticState.lastStoryId && (
        <div className="flex items-start gap-2">
          <VerdictIcon verdict={criticState.lastVerdict} />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-mono text-cap font-semibold text-fg-2">
                {criticState.lastStoryId}
              </span>
              {criticState.lastScore !== null && (
                <span className="text-cap text-fg-muted">
                  Score <span className="font-mono tabular-nums">{criticState.lastScore}/100</span>
                </span>
              )}
            </div>
            {criticState.lastSummary && (
              <div className="text-cap text-fg-muted mt-0.5 truncate" title={criticState.lastSummary}>
                {criticState.lastSummary}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Findings list */}
      {criticState.findings.length > 0 && (
        <div className="space-y-1">
          <div className="text-body font-semibold text-fg">Findings</div>
          {criticState.findings.map((f, i) => (
            <div key={i} className="flex items-start gap-2 text-cap">
              <span className={`w-14 shrink-0 ${SEVERITY_COLOR[f.severity] || SEVERITY_COLOR.low}`}>
                {f.severity ? f.severity[0].toUpperCase() + f.severity.slice(1) : 'Low'}
              </span>
              <span className="text-fg-2 min-w-0">
                {f.file && <code className="font-mono text-fg mr-1">{f.file}</code>}
                {f.msg}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// GanTab
// ---------------------------------------------------------------------------
export function GanTab({ loopId }: { loopId: string }) {
  const { data: loop, refetch } = useRalphLoop(loopId);
  const [skipping, setSkipping] = useState(false);
  const [clearing, setClearing] = useState(false);

  const criticState = loop?.criticState as GanCriticState | null | undefined;
  const stuckCritic = criticState?.stuckCritic ?? false;

  const handleSkipCritic = async () => {
    setSkipping(true);
    try {
      await skipCriticNextIter(loopId);
      await refetch();
    } finally {
      setSkipping(false);
    }
  };

  const handleClearStuck = async () => {
    setClearing(true);
    try {
      await clearStuckCritic(loopId);
      await refetch();
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* STUCK-CRITIC banner */}
      {stuckCritic && (
        <div role="status" className="rounded-lg border border-line bg-surface-2 p-3 flex flex-wrap items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-err shrink-0 mt-0.5" aria-hidden="true" />
          <div className="flex-1 min-w-[12rem]">
            <div className="text-body font-semibold text-fg mb-1">Critic stuck</div>
            <div className="text-cap text-fg-2">
              The critic was unable to evaluate the current story. Check STUCK-CRITIC.md for details,
              fix the verification environment, then resume.
            </div>
          </div>
          <Button size="sm" variant="secondary" icon={Trash2} onClick={handleClearStuck} disabled={clearing} className="shrink-0">
            {clearing ? 'Clearing...' : 'Clear and resume'}
          </Button>
        </div>
      )}

      {/* Runtime info */}
      <div className="rounded-xl border border-line bg-surface-2 px-4 py-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-1.5">
          <span className="text-cap text-fg-muted">Runtime</span>
          <span className="text-cap font-mono text-fg">
            {loop?.runtime || 'pi'}
          </span>
        </div>
        <div className="w-px h-4 bg-line" />
        <div className="flex items-center gap-1.5">
          <span className="text-cap text-fg-muted">Critic</span>
          <span className={`text-cap ${loop?.criticEnabled !== false ? 'text-fg' : 'text-fg-muted'}`}>
            {loop?.criticEnabled !== false ? 'Enabled' : 'Disabled'}
          </span>
        </div>
        <div className="ml-auto">
          <Button
            size="sm"
            variant="ghost"
            icon={SkipForward}
            onClick={handleSkipCritic}
            disabled={skipping || loop?.criticEnabled === false}
            title="Skip critic for the next iteration only"
          >
            {skipping ? 'Queuing...' : 'Skip next critic'}
          </Button>
        </div>
      </div>

      {/* Critic state card */}
      <div className="rounded-xl border border-line bg-surface-2">
        <div className="px-4 py-2 border-b border-line">
          <h3 className="text-body font-semibold text-fg">Last critic result</h3>
        </div>
        <div className="p-4">
          {criticState ? (
            <CriticStateCard criticState={criticState} />
          ) : (
            <div className="text-center text-fg-muted text-body py-4">
              No critic results yet.
            </div>
          )}
        </div>
      </div>

      {/* Story progress (same data source as PRD tab) */}
      <div className="rounded-xl border border-line bg-surface-2 px-4 py-2">
        <span className="text-cap text-fg-muted">
          Stories: <span className="font-mono tabular-nums">{loop?.storiesDone ?? 0}/{loop?.storiesTotal ?? 0}</span> complete
        </span>
      </div>
    </div>
  );
}
