import { useState } from 'react';
import { ChevronDown, ChevronUp, Trash2, Plus, AlertTriangle, X, Sparkles } from 'lucide-react';
import type {
  CouncilSeat, CouncilBackend, CouncilLevelBackend, CouncilTools, CouncilContext,
} from '../../lib/types';
import type { ModelInfo } from '../../lib/types/system';
import ModelPicker from '../ModelPicker';
import { AutoGrowTextarea } from '../ui/AutoGrowTextarea';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { FeatureToggle } from '../ui/FeatureToggle';
import { TOUCH_HIT } from '../ui/touch';
import { useSkills } from '../../hooks/useSkills';
import { useSettings } from '../../hooks/useSettings';
import { useToast } from '../../hooks/useToast';
import { expandWithAi } from '../../lib/api/ai-expand';
import { Avatar, ToolPill, BackendPill } from './council-ui';
import { buildSeatColors, normalizeDraft } from './council-meta';
import { resolveSeatBackend, resolveSeatModel, describeBackend, describeModel } from './council-cascade';

// Calm redesign (2026-10-27): a selected segment is a neutral raised surface.
// Full tools keeps its warning ink (ToolPill pairs it with an icon), the one
// choice here that lets a seat change the machine.
const TOOLS: { v: CouncilTools; label: string; cls: string }[] = [
  { v: 'none', label: 'None', cls: 'bg-surface text-fg' },
  { v: 'read-only', label: 'Read-only', cls: 'bg-surface text-fg' },
  { v: 'full', label: 'Full', cls: 'bg-surface text-err' },
];

const CONTEXTS: { v: CouncilContext; label: string; cls: string }[] = [
  { v: 'none', label: 'None', cls: 'bg-surface text-fg' },
  { v: 'standard', label: 'Standard', cls: 'bg-surface text-fg' },
  { v: 'full', label: 'Full', cls: 'bg-surface text-fg' },
];

// One look for every seat field. 16px on a finger so iOS does not zoom on
// focus (DESIGN-SYSTEM.md Rule Y3).
const FIELD_CLS = 'w-full bg-[var(--bg-input)] border border-line rounded-lg px-2.5 py-2 text-body coarse:text-lead text-fg outline-none focus:border-accent placeholder:text-fg-muted';

const CONTEXT_NOTE: Record<CouncilContext, string> = {
  none: 'Persona only -- no ExSecAI / CLAUDE.md.',
  standard: 'Adds the project operating rules.',
  full: 'Chat identity + live memory (heavier).',
};

/** Searchable multi-select for attaching specific skills (the project has 100+). */
function SkillsPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const { data: skills } = useSkills();
  const [q, setQ] = useState('');
  const all = (skills || []).map(s => s.name);
  const matches = q.trim()
    ? all.filter(n => n.toLowerCase().includes(q.trim().toLowerCase()) && !value.includes(n)).slice(0, 8)
    : [];
  return (
    <div>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-1.5">
          {value.map(n => (
            <span key={n} className="inline-flex items-center gap-1 text-mini pl-2 pr-0.5 py-0.5 rounded-full bg-surface-2 border border-line text-fg-2 font-mono">
              {n}
              <button type="button" aria-label={`Remove skill ${n}`} title={`Remove skill ${n}`}
                onClick={() => onChange(value.filter(x => x !== n))}
                className={`${TOUCH_HIT} inline-flex items-center justify-center rounded-full w-4 h-4 hover:text-fg active:opacity-70`}><X className="w-3 h-3" /></button>
            </span>
          ))}
        </div>
      )}
      <div className="relative">
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search skills to attach..."
          aria-label="Search skills to attach" className={`${FIELD_CLS} coarse:min-h-11`} />
        {matches.length > 0 && (
          // Opaque in every theme: the tertiary tint alone is see-through on the
          // light themes (ui/AGENTS.md "A MENU PANEL IS OPAQUE").
          <div className="absolute z-dropdown mt-1 w-full [background:linear-gradient(var(--bg-tertiary),var(--bg-tertiary)),var(--bg-primary)] border border-line-strong rounded-lg max-h-48 overflow-y-auto shadow-lg">
            {matches.map(n => (
              <button key={n} type="button" onClick={() => { onChange([...value, n]); setQ(''); }}
                className="w-full text-left px-3 py-1.5 coarse:min-h-11 text-cap text-fg-2 hover:text-fg hover:bg-[var(--nav-hover-bg)] active:opacity-70">{n}</button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Seg<T extends string | null>({ value, options, onChange }: { value: T; options: { v: T; label: string; cls: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="flex w-full bg-surface-2 rounded-lg p-0.5">
      {options.map(o => (
        <button key={String(o.v)} type="button" aria-pressed={value === o.v} onClick={() => onChange(o.v)}
          className={`${TOUCH_HIT} flex-1 text-xs font-semibold py-1.5 rounded-md transition-press active:scale-[0.97] ${value === o.v ? o.cls :'text-fg-2 hover:text-fg'}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

const Label = ({ children }: { children: React.ReactNode }) => (
  <span className="block text-cap font-medium text-fg-2 mb-1.5">{children}</span>
);

// Shared look for the persona/instructions prompt fields.
const PROMPT_FIELD_CLS = `${FIELD_CLS} leading-relaxed`;

export interface CouncilTier { backend: CouncilLevelBackend | null; model: string | null }

/**
 * What the persona designer is asked to work from. The council question is what
 * makes a refinement specific rather than generic, so it is sent when the form
 * knows it.
 */
function personaRefinePrompt(seat: CouncilSeat, question: string): string {
  const lines = [`Refine the persona for a seat on an AI council: "${seat.label}".`];
  if (question.trim()) lines.push(`The council is deliberating: "${question.trim()}"`);
  lines.push(seat.persona.trim()
    ? `Their persona today:\n${seat.persona.trim()}`
    : 'They have no persona yet -- write one from scratch.');
  lines.push('Sharpen the expertise, the perspective and the voice so this seat argues a distinct angle on that question.');
  return lines.join('\n\n');
}

function SeatRow({ seat, color, models, open, council, settingsModel, question, onToggle, onChange, onRemove }: {
  seat: CouncilSeat; color: string; models: ModelInfo[]; open: boolean;
  /** undefined = the council tier is UNKNOWN here (the create/edit form). */
  council: CouncilTier | undefined; settingsModel: string | null;
  question: string;
  onToggle: () => void; onChange: (s: CouncilSeat) => void; onRemove: () => void;
}) {
  const set = (patch: Partial<CouncilSeat>) => onChange({ ...seat, ...patch });
  const { showToast } = useToast();
  const [refining, setRefining] = useState(false);

  // Rewrites the persona and NOTHING else: a label/temperature the model also
  // returned is not what the user asked to change.
  const refinePersona = async () => {
    if (refining) return;
    setRefining(true);
    try {
      const { result } = await expandWithAi('persona', personaRefinePrompt(seat, question));
      const persona = (result as { persona?: unknown }).persona;
      if (typeof persona !== 'string' || !persona.trim()) {
        throw new Error('the model returned no persona text');
      }
      set({ persona });
      showToast('success', `Refined the persona for ${seat.label}`);
    } catch (err) {
      showToast('error', `Could not refine the persona: ${(err as Error).message}`);
    } finally {
      setRefining(false);
    }
  };

  // 'Inherit' (null) is what makes the council-level tier reachable at all --
  // every council already on disk pins a literal 'pi' on every seat.
  const backends: { v: CouncilBackend | null; label: string; cls: string }[] = [
    { v: null, label: 'Inherit', cls: 'bg-surface text-fg' },
    { v: 'pi', label: 'Pi', cls: 'bg-surface text-fg' },
    { v: 'claude', label: 'Claude Code', cls: 'bg-surface text-fg' },
  ];
  const rb = resolveSeatBackend(seat.backend, council?.backend ?? null);
  const rm = resolveSeatModel(seat.model, council?.model ?? null, settingsModel);
  // With the council tier unknown, an INHERITING field must not claim a
  // resolved value -- the council may pin one this form cannot see.
  const backendUnknown = !council && seat.backend === null;
  const modelUnknown = !council && !seat.model;
  const backendText = backendUnknown
    ? 'Runs on the council harness, else Pi'
    : `Runs on ${describeBackend(rb)}`;
  const modelText = modelUnknown
    ? `Uses the council model, else ${describeModel(resolveSeatModel(null, null, settingsModel))}`
    : `Uses ${describeModel(rm)}`;
  return (
    <div className={`border rounded-xl transition-colors ${open ? 'border-line-strong' : 'border-line'} bg-surface`}>
      <div className="flex items-center gap-3 px-3 py-2.5">
        <Avatar label={seat.label} color={color} size={32} />
        {/* Below sm the pills drop under the name, so the two buttons keep
            their 44px boxes on a phone; at sm and up the row is unchanged. */}
        <div className="min-w-0 flex-1 flex items-center gap-x-3 gap-y-1 max-sm:flex-wrap">
          <span className="min-w-0 truncate text-body font-semibold" style={{ color }} title={seat.label}>{seat.label}</span>
          <div className="ml-auto flex items-center gap-1.5 min-w-0 max-sm:ml-0">
            {/* The pill shows the RESOLVED harness/model, not the raw fields, so a
                seat set to Inherit still says what will actually run it. */}
            <BackendPill backend={backendUnknown ? null : rb.value} model={modelUnknown ? null : rm.value} className="text-micro px-2 py-0.5 min-w-0 truncate" />
            <ToolPill tools={seat.tools} />
          </div>
        </div>
        <IconButton icon={Trash2} size="sm" label={`Remove seat ${seat.label}`} onClick={onRemove} />
        <IconButton icon={open ? ChevronUp : ChevronDown} size="sm" label={`${open ? 'Collapse' : 'Expand'} ${seat.label}`}
          aria-expanded={open} onClick={onToggle} />
      </div>
      {!open && seat.persona && (
        <div className="px-3 pb-2.5 -mt-1 text-mini text-fg-muted line-clamp-1">{seat.persona}</div>
      )}
      {open && (
        <div className="px-3 pb-3.5 pt-0.5 border-t border-line">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
            <div><Label>Display name</Label>
              <input value={seat.label} onChange={e => set({ label: e.target.value })} aria-label="Display name"
                className={`${FIELD_CLS} coarse:min-h-11`} />
            </div>
            <div><Label>Backend</Label>
              <Seg value={seat.backend === 'claude-code' ? 'claude' : seat.backend} options={backends} onChange={v => set({ backend: v })} />
              <p className="mt-1.5 text-mini text-fg-muted">{backendText}</p>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
            <div><Label>Model</Label>
              <ModelPicker value={seat.model} onChange={spec => set({ model: spec })} models={models} placeholder="Inherit from the council" fullWidth />
              <p className="mt-1.5 text-mini text-fg-muted">{modelText}</p>
            </div>
            <div><Label>Tools</Label><Seg value={seat.tools} options={TOOLS} onChange={v => set({ tools: v })} /></div>
          </div>
          {seat.tools === 'full' && (
            <div className="flex gap-2.5 items-start mt-2.5 px-3 py-2.5 rounded-lg bg-err/[0.08] border border-err/20 text-mini text-err leading-snug">
              <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5 text-err" />
              <span><strong>Full tools lets this seat write files and run commands</strong> during the deliberation. Use it only when a seat must read the real code; otherwise prefer Read-only.</span>
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
            <div><Label>Context</Label><Seg value={seat.context} options={CONTEXTS} onChange={v => set({ context: v })} /></div>
            <div className="flex items-end pb-1.5">
              <p className={`text-mini leading-snug ${seat.context === 'full' ? 'text-warn' : 'text-fg-muted'}`}>{CONTEXT_NOTE[seat.context]}</p>
            </div>
          </div>
          <div className="mt-3"><Label>Skills</Label><SkillsPicker value={seat.skills} onChange={v => set({ skills: v })} /></div>
          <div className="mt-3">
            <FeatureToggle label="Can end the discussion" enabled={seat.canEnd} onToggle={() => set({ canEnd: !seat.canEnd })} />
          </div>
          <div className="mt-3">
            <div className="flex items-center justify-between">
              <Label>Persona (who they are)</Label>
              <Button size="sm" icon={Sparkles} loading={refining} onClick={refinePersona} className="mb-1.5 shrink-0 whitespace-nowrap">
                {refining ? 'Refining...' : 'Refine with AI'}
              </Button>
            </div>
            <AutoGrowTextarea value={seat.persona} onChange={v => set({ persona: v })} minHeight={132} maxHeight={420}
              className={PROMPT_FIELD_CLS} />
          </div>
          <div className="mt-3"><Label>Instructions (standing rules)</Label>
            <AutoGrowTextarea value={seat.instructions} onChange={v => set({ instructions: v })} minHeight={84} maxHeight={300}
              placeholder="Optional. e.g. Keep turns under 120 words."
              className={PROMPT_FIELD_CLS} />
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * `council` is the council-level tier a seat inherits when its own field is
 * null. It is OPTIONAL because the create/edit form has no council-level value
 * to hand (that tier is edited on the deliberation page); when it is absent an
 * inheriting seat says so instead of naming a value it cannot know.
 */
export function SeatEditor({ seats, onChange, models, council, question = '' }: {
  seats: CouncilSeat[];
  onChange: (s: CouncilSeat[]) => void;
  models: ModelInfo[];
  council?: CouncilTier;
  /** The council question, so "Refine with AI" can aim a persona at it. */
  question?: string;
}) {
  const [openId, setOpenId] = useState<string | null>(seats[0]?.id ?? null);
  const { data: settings } = useSettings();
  const settingsModel = settings?.default_model ?? null;
  const colors = buildSeatColors(seats);
  const update = (s: CouncilSeat) => onChange(seats.map(x => (x.id === s.id ? s : x)));
  const remove = (id: string) => onChange(seats.filter(x => x.id !== id));
  const add = () => {
    const s = normalizeDraft({ label: `Seat ${seats.length + 1}`, persona: '' }, seats.length);
    onChange([...seats, s]);
    setOpenId(s.id);
  };
  return (
    <div className="flex flex-col gap-2.5">
      {seats.map(s => (
        <SeatRow key={s.id} seat={s} color={colors[s.id]} models={models}
          council={council} settingsModel={settingsModel} question={question}
          open={openId === s.id} onToggle={() => setOpenId(openId === s.id ? null : s.id)}
          onChange={update} onRemove={() => remove(s.id)} />
      ))}
      <button type="button" onClick={add}
        className="w-full border border-dashed border-line rounded-xl py-2.5 coarse:min-h-11 text-body font-semibold text-fg-muted hover:border-accent hover:text-accent transition-press active:scale-[0.97] flex items-center justify-center gap-2">
        <Plus className="w-3.5 h-3.5" />Add a seat
      </button>
    </div>
  );
}
