import { useMemo } from 'react';
import { Users, ListChecks, Play, ClipboardCheck, Lightbulb, Circle, CircleDot, CheckCircle2, CircleSlash, CircleAlert } from 'lucide-react';
import type { TraceEvent, FactoryStage, FactoryStageStatus, FactoryPipelineState } from '../../lib/types';

const STAGE_CONFIG: Record<FactoryStage, { label: string; icon: typeof Users }> = {
  multiagent: { label: 'Multi-Agent', icon: Users },
  planning: { label: 'Planning', icon: ListChecks },
  execution: { label: 'Execution', icon: Play },
  evaluation: { label: 'Evaluation', icon: ClipboardCheck },
  skill_extraction: { label: 'Skill Extract', icon: Lightbulb },
};

interface DerivedPipeline {
  stages: FactoryPipelineState[];
  contextEvt: TraceEvent | undefined;
  decomposeEvt: TraceEvent | undefined;
  steeringCount: number;
}

function deriveFactoryPipeline(events: TraceEvent[]): DerivedPipeline {
  const stages: FactoryPipelineState[] = [];
  const seen = new Set<string>();
  let hasFactoryPrefix = false;
  let contextEvt: TraceEvent | undefined;
  let decomposeEvt: TraceEvent | undefined;
  let steeringCount = 0;

  for (const evt of events) {
    // Track whether any genuine factory_* event has fired
    if (evt.type.startsWith('factory_')) hasFactoryPrefix = true;

    // Multi-agent
    if (evt.type === 'factory_multiagent_start' && !seen.has('multiagent')) {
      seen.add('multiagent');
      stages.push({ stage: 'multiagent', status: 'running' });
    }
    if (evt.type === 'factory_multiagent_complete') {
      const s = stages.find(x => x.stage === 'multiagent');
      if (s) {
        s.status = evt.error ? 'failed' : 'done';
        s.detail = evt.error
          ? `Failed: ${evt.error}`
          : `${evt.agents || 0} agents, ${evt.pattern || ''}`;
      }
    }

    // Planning
    if (evt.type === 'factory_planning_start' && !seen.has('planning')) {
      seen.add('planning');
      stages.push({ stage: 'planning', status: 'running' });
    }
    if (evt.type === 'factory_planning_complete') {
      const s = stages.find(x => x.stage === 'planning');
      if (s) {
        s.status = evt.error ? 'failed' : 'done';
        s.detail = evt.error
          ? `Failed: ${evt.error}`
          : `${evt.phases || 0} phases`;
      }
    }

    // Execution and evaluation -- only show when a genuine factory_* event exists,
    // otherwise these fire for ALL tasks (session_start/evaluation_start are standard events)
    if (hasFactoryPrefix) {
      if (evt.type === 'session_start' && !seen.has('execution')) {
        seen.add('execution');
        stages.push({ stage: 'execution', status: 'running' });
      }
      if (evt.type === 'session_end') {
        const s = stages.find(x => x.stage === 'execution');
        if (s) {
          s.status = evt.status === 'failed' ? 'failed' : 'done';
        }
      }
      if (evt.type === 'evaluation_start' && !seen.has('evaluation')) {
        seen.add('evaluation');
        stages.push({ stage: 'evaluation', status: 'running' });
      }
      if (evt.type === 'evaluation_end') {
        const s = stages.find(x => x.stage === 'evaluation');
        if (s) {
          s.status = 'done';
          s.detail = evt.passed ? 'PASSED' : 'FAILED';
        }
      }
    }

    // Skill extraction
    if (evt.type === 'factory_skill_extraction_start' && !seen.has('skill_extraction')) {
      seen.add('skill_extraction');
      stages.push({ stage: 'skill_extraction', status: 'running' });
    }
    if (evt.type === 'factory_skill_extraction_complete') {
      const s = stages.find(x => x.stage === 'skill_extraction');
      if (s) s.status = 'done';
    }

    // Collect badge data in the same pass
    if (evt.type === 'factory_context_injected' && !contextEvt) contextEvt = evt;
    if (evt.type === 'factory_decompose' && !decomposeEvt) decomposeEvt = evt;
    if (evt.type === 'factory_steering_injected') steeringCount++;
  }

  return { stages, contextEvt, decomposeEvt, steeringCount };
}

// Calm stepper (prototype task-detail): each stage is a glyph + its name + the
// state as a WORD, in the state's colour. No tinted pills, no colour-only dot.
const STAGE_STATE: Record<FactoryStageStatus, { word: string; icon: typeof Users; tone: string }> = {
  pending: { word: 'Next', icon: Circle, tone: 'text-fg-muted' },
  running: { word: 'Running', icon: CircleDot, tone: 'text-accent' },
  done: { word: 'Done', icon: CheckCircle2, tone: 'text-ok' },
  skipped: { word: 'Skipped', icon: CircleSlash, tone: 'text-fg-muted' },
  failed: { word: 'Failed', icon: CircleAlert, tone: 'text-err' },
};

interface Props {
  traceEvents: TraceEvent[];
}

export default function FactoryPipelineIndicator({ traceEvents }: Props) {
  const { stages: pipeline, contextEvt, decomposeEvt, steeringCount } = useMemo(
    () => deriveFactoryPipeline(traceEvents),
    [traceEvents],
  );

  // Only render when factory events exist
  const hasFactoryEvents = pipeline.length > 0 || contextEvt || decomposeEvt;
  if (!hasFactoryEvents) return null;

  return (
    <section aria-label="Factory pipeline" className="rounded-xl border border-line bg-surface px-3 py-2 space-y-1.5">
      {/* Stage stepper */}
      <ol className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
        {pipeline.map(s => {
          const config = STAGE_CONFIG[s.stage];
          const st = STAGE_STATE[s.status];
          const Glyph = st.icon;
          return (
            <li key={s.stage} className="flex items-center gap-1.5 text-cap whitespace-nowrap" title={s.detail || ''}>
              <Glyph className={`w-3.5 h-3.5 shrink-0 ${st.tone}`} aria-hidden="true" />
              <span className={s.status === 'pending' || s.status === 'skipped' ? 'text-fg-muted' : 'text-fg'}>{config.label}</span>
              <span className={st.tone}>{st.word}</span>
            </li>
          );
        })}
      </ol>

      {/* Context injection, decompose, steering: plain muted notes */}
      {(contextEvt || decomposeEvt || steeringCount > 0) && (
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-mini text-fg-muted">
          {contextEvt?.hasMultiAgent && <span>+ multi-agent context</span>}
          {contextEvt?.hasPlan && <span>+ plan context</span>}
          {contextEvt?.hasCheckpoint && <span>+ checkpoint recovery</span>}
          {decomposeEvt && <span>Decomposed into {decomposeEvt.childTasks || '?'} tasks</span>}
          {steeringCount > 0 && <span className="font-mono">Steering x{steeringCount}</span>}
        </div>
      )}
    </section>
  );
}
