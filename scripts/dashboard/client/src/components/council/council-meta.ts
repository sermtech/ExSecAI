import type {
  LiveStatus, CouncilTools, CouncilWorkflow, CouncilMode, CouncilBackend, CouncilContext, CouncilSeat, CouncilSeatDraft,
} from '../../lib/types';

// Data shared by the council components. Kept out of council-ui.tsx because a
// module that exports components may export ONLY components
// (react-refresh/only-export-components).

// Seat ink. Calm redesign (2026-10-27): seats no longer carry eight fixed
// identity hues -- a speaker is told apart by name and initial on a neutral
// surface. The map stays (every view mode reads it, and Split tints a card with
// it through color-mix) but every value is a THEME variable, so all 32 themes
// reskin it. 'user' keeps the accent, the one voice that is not the panel's.
const SEAT_INK = 'var(--text-primary)';
const USER_INK = 'var(--accent-primary)';

export function buildSeatColors(panel: { id: string }[]): Record<string, string> {
  const map: Record<string, string> = { user: USER_INK };
  panel.forEach(s => { map[s.id] = SEAT_INK; });
  return map;
}

export const seatInitial = (label: string) => (label.trim()[0] || '?').toUpperCase();

export const TOOL_META: Record<CouncilTools, { label: string; cls: string }> = {
  none: { label: 'No tools', cls: 'text-fg-muted' },
  'read-only': { label: 'Read-only', cls: 'text-fg-2' },
  // The one tier that can change the machine keeps a warning colour; ToolPill
  // adds the icon so it is never colour alone.
  full: { label: 'Full tools', cls: 'text-err' },
};

/**
 * A council's live state as the build area's one status vocabulary
 * (`flow/status-word.ts`, drawn by `StatusWord`): the icon and tone come from
 * `status`, the council's own word from `label`. The header used to draw a coloured
 * dot of its own while the rail drew a check circle (BUILD-07).
 */
export const LIVE_STATUS_META: Record<LiveStatus, { status: string; label: string }> = {
  idle: { status: 'idle', label: 'Idle' },
  // Never pulses: while a seat speaks, its typing caret is the page's one live mark.
  deliberating: { status: 'running', label: 'Deliberating' },
  consensus: { status: 'complete', label: 'Consensus reached' },
  stuck: { status: 'halted', label: 'Stuck' },
  complete: { status: 'complete', label: 'Complete' },
  failed: { status: 'failed', label: 'Failed' },
};

export const WORKFLOW_LABEL: Record<CouncilWorkflow, string> = {
  full: 'Full deliberation',
  quick: 'Quick ask',
  'debate-to-consensus': 'Debate to consensus',
  fanout: 'One-shot fan-out',
};

export const MODES: { key: CouncilMode; label: string; primary: boolean }[] = [
  { key: 'transcript', label: 'Transcript', primary: true },
  { key: 'stage', label: 'Stage', primary: true },
  { key: 'columns', label: 'Columns', primary: true },
  { key: 'focus', label: 'Focus', primary: false },
  { key: 'split', label: 'Split-Debate', primary: false },
  { key: 'threaded', label: 'Threaded', primary: false },
  { key: 'timeline', label: 'Timeline', primary: false },
  { key: 'briefing', label: 'Briefing', primary: false },
];

const SEAT_BACKENDS: CouncilBackend[] = ['pi', 'claude', 'claude-code'];

let seatCounter = 0;
/** A drafted seat (AI design, template, blank) as a complete CouncilSeat. */
export function normalizeDraft(d: CouncilSeatDraft, i = 0): CouncilSeat {
  return {
    id: d.id || `seat-${Date.now().toString(36)}-${seatCounter++}`,
    label: d.label || `Seat ${i + 1}`,
    persona: d.persona || `You are ${d.label || 'a panelist'}.`,
    instructions: d.instructions || '',
    // An EXPLICIT null is "inherit the council harness" and must survive; an
    // ABSENT backend is the historical seat default of 'pi', matching the
    // server's normalizeSeat.
    backend: d.backend === null ? null : (SEAT_BACKENDS.includes(d.backend as CouncilBackend) ? (d.backend as CouncilBackend) : 'pi'),
    model: d.model ?? null,
    tools: (['none', 'read-only', 'full'] as CouncilTools[]).includes(d.tools as CouncilTools) ? (d.tools as CouncilTools) : 'none',
    context: (['none', 'standard', 'full'] as CouncilContext[]).includes(d.context as CouncilContext) ? (d.context as CouncilContext) : 'none',
    skills: Array.isArray(d.skills) ? d.skills.map(s => String(s).trim()).filter(Boolean) : [],
    canEnd: d.canEnd !== false,
    temperature: typeof d.temperature === 'number' ? d.temperature : 0.7,
  };
}
