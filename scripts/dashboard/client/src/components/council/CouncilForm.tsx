import { useState } from 'react';
import { Sparkles, Play, Minus, Plus, ArrowLeft, Wand2, ShieldAlert } from 'lucide-react';
import { useCouncilTemplates, useSuggestPanel } from '../../hooks/useCouncils';
import { useModels } from '../../hooks/useModels';
import { useToast } from '../../hooks/useToast';
import { useConfirm } from '../../contexts/confirm-context-value';
import { expandWithAi } from '../../lib/api/ai-expand';
import type { CouncilSeat, CouncilSeatDraft, CouncilWorkflow } from '../../lib/types';
import { SeatEditor, type CouncilTier } from './SeatEditor';
import { normalizeDraft } from './council-meta';
import { AutoGrowTextarea } from '../ui/AutoGrowTextarea';
import { Button } from '../ui/Button';
import { TOUCH_HIT } from '../ui/touch';
import { WORKFLOW_LABEL } from './council-meta';

// Every workflow council-engine.js implements. 'fanout' shipped in the engine
// with a label already in WORKFLOW_LABEL, and was simply never offered here.
const WORKFLOWS: CouncilWorkflow[] = ['full', 'quick', 'debate-to-consensus', 'fanout'];

export interface CouncilFormValues {
  /** Collected question text (trimmed). */
  question: string;
  /** Background brief injected into every seat's turn prompt. '' = none. */
  brief: string;
  seats: CouncilSeat[];
  workflow: CouncilWorkflow;
  rounds: number;
  /**
   * OPTIONAL workspace attachment. null = unattached, which is what most
   * councils are: a career or wellbeing question has no directory. Only a
   * council pointed at a codebase needs one.
   */
  workspaceDir: string | null;
  /** A sensible default name: the question, else the picked template, else Untitled. */
  suggestedName: string;
}

interface CouncilDesign {
  workflow: CouncilWorkflow;
  rounds: number;
  brief: string;
  panel: CouncilSeatDraft[];
}

/**
 * Validate a `council-design` response COMPLETELY before the caller touches any
 * form state. Throwing here is what makes the apply atomic: a design that is
 * wrong in one field changes nothing, rather than leaving the form half-rewritten
 * with a workflow from the model and a panel from the user.
 */
function readCouncilDesign(result: unknown): CouncilDesign {
  if (!result || typeof result !== 'object') throw new Error('the response was not a design object');
  const { workflow, rounds, brief, panel } = result as Record<string, unknown>;

  if (typeof workflow !== 'string' || !(WORKFLOWS as string[]).includes(workflow)) {
    throw new Error(`"${String(workflow)}" is not a workflow this council can run`);
  }
  if (!Number.isInteger(rounds) || (rounds as number) < 1 || (rounds as number) > 12) {
    throw new Error('the round count is missing or outside 1-12');
  }
  if (typeof brief !== 'string' || !brief.trim()) throw new Error('the brief is missing');
  if (!Array.isArray(panel) || panel.length === 0) throw new Error('the panel is missing');

  const seats: CouncilSeatDraft[] = panel.map((raw, i) => {
    const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    if (typeof s.label !== 'string' || !s.label.trim()) throw new Error(`seat ${i + 1} has no label`);
    if (typeof s.persona !== 'string' || !s.persona.trim()) throw new Error(`seat ${i + 1} has no persona`);
    return {
      label: s.label.trim(),
      persona: s.persona.trim(),
      temperature: typeof s.temperature === 'number' ? s.temperature : 0.7,
    };
  });

  return { workflow: workflow as CouncilWorkflow, rounds: rounds as number, brief, panel: seats };
}

/**
 * Shared council create/edit form. Owns the question + panel + workflow + rounds
 * editing surface (and the optional template gallery). The parent owns the
 * mutation and decides what to do with the collected values on submit.
 */
export function CouncilForm({
  title,
  showTemplates = false,
  submitLabel,
  busy = false,
  initialQuestion = '',
  initialBrief = '',
  initialSeats = [],
  initialWorkflow = 'full',
  initialRounds = 3,
  initialWorkspaceDir = '',
  council,
  onSubmit,
  onCancel,
}: {
  title: string;
  showTemplates?: boolean;
  submitLabel: string;
  busy?: boolean;
  initialQuestion?: string;
  initialBrief?: string;
  initialSeats?: CouncilSeat[];
  initialWorkflow?: CouncilWorkflow;
  initialRounds?: number;
  /** Prefills the (optional) workspace attachment; '' = unattached. */
  initialWorkspaceDir?: string;
  /**
   * The council-level harness/model tier, when one exists (editing). Absent on
   * create -- there is no council yet, so an inheriting seat must keep hedging
   * rather than name a value nobody has chosen.
   */
  council?: CouncilTier;
  onSubmit: (values: CouncilFormValues) => void;
  onCancel: () => void;
}) {
  const { data: templates } = useCouncilTemplates();
  const { models } = useModels();
  const suggestMut = useSuggestPanel();
  const { showToast } = useToast();

  const [question, setQuestion] = useState(initialQuestion);
  const [brief, setBrief] = useState(initialBrief);
  const [aiBusy, setAiBusy] = useState<null | 'brief' | 'design'>(null);
  const [templateId, setTemplateId] = useState<string | null>(null);
  // Normalize incoming seats so newer fields (context/skills) are always present,
  // even for councils loaded from an older server or schema.
  // Normalized ONCE and kept: a seat without an id gets a fresh one each time it is
  // normalized, so the dirty check below must compare against this same array.
  const [openedSeats] = useState<CouncilSeat[]>(() => initialSeats.map((s, i) => normalizeDraft(s, i)));
  const [seats, setSeats] = useState<CouncilSeat[]>(openedSeats);
  const [workflow, setWorkflow] = useState<CouncilWorkflow>(initialWorkflow);
  const [rounds, setRounds] = useState(initialRounds);
  const [workspaceDir, setWorkspaceDir] = useState(initialWorkspaceDir);
  // What the form opened with, to tell an untouched form from a filled one.
  const dirty = question !== initialQuestion || brief !== initialBrief || workflow !== initialWorkflow
    || rounds !== initialRounds || workspaceDir !== initialWorkspaceDir || templateId !== null
    || (seats !== openedSeats && JSON.stringify(seats) !== JSON.stringify(openedSeats));

  // LEAVING A FILLED FORM ASKS FIRST (BUILD-30), in the app's own dialog -- the same
  // pattern the automation page's Discard uses. An untouched form leaves at once.
  const confirm = useConfirm();
  const requestCancel = async () => {
    if (dirty && !(await confirm({
      title: 'Discard this council?',
      message: 'The question, brief and panel you set up here have not been saved. Leaving discards them.',
      confirmLabel: 'Discard',
    }))) return;
    onCancel();
  };

  const pickTemplate = (id: string) => {
    const t = (templates || []).find(x => x.id === id);
    if (!t) return;
    setTemplateId(id);
    setSeats(t.panel.map((d, i) => normalizeDraft(d, i)));
    setWorkflow(t.workflow);
    setRounds(t.rounds);
  };

  const suggest = async () => {
    if (!question.trim()) return;
    try {
      const res = await suggestMut.mutateAsync(question.trim());
      setSeats(res.panel.map((d, i) => normalizeDraft(d, i)));
      setTemplateId(null);
    } catch { /* error toast shown by the mutation */ }
  };

  const draftBrief = async () => {
    if (!question.trim() || aiBusy) return;
    setAiBusy('brief');
    try {
      const { result } = await expandWithAi('brief', question.trim(), {
        topic: question.trim(), agentCount: seats.length,
      });
      const text = (result as { brief?: unknown }).brief;
      if (typeof text !== 'string' || !text.trim()) throw new Error('the model returned no brief text');
      setBrief(text);
      showToast('success', 'Drafted a brief');
    } catch (err) {
      showToast('error', `Could not draft a brief: ${(err as Error).message}`);
    } finally {
      setAiBusy(null);
    }
  };

  // Whole-council design. readCouncilDesign validates EVERY field first, so a
  // malformed response leaves the workflow, the rounds, the brief and the panel
  // exactly as they were.
  const designCouncil = async () => {
    if (!question.trim() || aiBusy) return;
    setAiBusy('design');
    try {
      const { result } = await expandWithAi('council-design', question.trim(),
        brief.trim() ? { brief: brief.trim() } : {});
      const design = readCouncilDesign(result);
      setWorkflow(design.workflow);
      setRounds(design.rounds);
      setBrief(design.brief);
      setSeats(design.panel.map((d, i) => normalizeDraft(d, i)));
      setTemplateId(null);
      showToast('success', `Designed a ${design.panel.length}-seat council`);
    } catch (err) {
      showToast('error', `Could not design the council: ${(err as Error).message}`);
    } finally {
      setAiBusy(null);
    }
  };

  const submit = () => {
    if (!seats.length) return;
    const tplName = (templates || []).find(t => t.id === templateId)?.name;
    onSubmit({
      question: question.trim(),
      brief: brief.trim(),
      seats,
      workflow,
      rounds,
      // Empty stays NULL, never '': an unattached council must reach the server
      // with no directory at all.
      workspaceDir: workspaceDir.trim() || null,
      suggestedName: question.trim() || tplName || 'Untitled council',
    });
  };

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-[760px] mx-auto px-7 pt-6 pb-28">
          <Button variant="ghost" size="sm" icon={ArrowLeft} onClick={() => void requestCancel()} className="-ml-2.5 mb-1.5">Councils</Button>
          <h1 className="text-heading font-semibold mb-5">{title}</h1>

          <div className="flex items-center justify-between mb-2">
            <label className="text-cap font-medium text-fg-2">Your question</label>
            <Button size="sm" icon={Wand2} className="shrink-0 whitespace-nowrap" loading={aiBusy === 'design'} onClick={designCouncil} disabled={!question.trim() || aiBusy !== null}
              title="Propose a workflow, a round count, a brief and a panel from the question">
              {aiBusy === 'design' ? 'Designing...' : 'Design with AI'}
            </Button>
          </div>
          <AutoGrowTextarea value={question} onChange={setQuestion} minHeight={64} maxHeight={200}
            placeholder="What do you want the room to argue about?"
            className="w-full bg-[var(--bg-input)] border border-line rounded-xl px-4 py-3.5 text-lead font-medium text-fg outline-none focus:border-accent placeholder:text-fg-muted placeholder:font-normal" />

          {showTemplates && (
            <div className="mt-6">
              <label className="block text-cap font-medium text-fg-2 mb-2.5">Start from a template</label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {(templates || []).map(t => (
                  <button key={t.id} onClick={() => pickTemplate(t.id)}
                    aria-pressed={templateId === t.id}
                    className={`text-left rounded-xl px-3 py-2.5 border transition-press active:scale-[0.97] ${templateId === t.id ? 'border-line-strong bg-surface-2' : 'border-line bg-surface hover:border-line-strong'}`}>
                    <div className="text-cap font-semibold mb-0.5">{t.name}</div>
                    <div className="text-micro text-fg-muted leading-tight line-clamp-2">{t.description}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* The brief rides along in every seat's turn prompt (council-engine
              buildPrompt), so it is the cheapest way to give the whole room
              shared background. */}
          <div className="mt-6">
            <div className="flex items-center justify-between mb-2">
              <label htmlFor="council-brief" className="text-cap font-medium text-fg-2">Brief (optional background)</label>
              <Button size="sm" className="shrink-0 whitespace-nowrap" icon={Sparkles} loading={aiBusy === 'brief'} onClick={draftBrief} disabled={!question.trim() || aiBusy !== null}>
                {aiBusy === 'brief' ? 'Drafting...' : 'Draft with AI'}
              </Button>
            </div>
            <AutoGrowTextarea id="council-brief" aria-label="Brief" value={brief} onChange={setBrief} minHeight={90} maxHeight={320}
              placeholder="Goals, key questions, context, constraints. Every seat sees this on every turn."
              className="w-full bg-[var(--bg-input)] border border-line rounded-xl px-4 py-3 text-body coarse:text-lead text-fg leading-relaxed outline-none focus:border-accent placeholder:text-fg-muted" />
          </div>

          {/* OPTIONAL. Left empty (the default) the council behaves exactly as
              councils always have: seat tools root at the data root and the
              brief is sent verbatim. Filled in, every seat's file tools root at
              that directory and its .exsecai/context.md rides the brief. */}
          <div className="mt-6">
            <div className="flex items-center justify-between mb-2">
              <label htmlFor="council-workspace" className="text-cap font-medium text-fg-2">
                Workspace (optional)
              </label>
              {workspaceDir.trim() !== '' && (
                <Button variant="ghost" size="sm" onClick={() => setWorkspaceDir('')}>Clear workspace</Button>
              )}
            </div>
            <input id="council-workspace" aria-label="Workspace directory" type="text" spellCheck={false}
              value={workspaceDir} onChange={(e) => setWorkspaceDir(e.target.value)}
              placeholder="Leave empty for a council with no codebase"
              className="w-full bg-[var(--bg-input)] border border-line rounded-xl px-4 py-2.5 text-body coarse:text-lead font-mono text-fg outline-none focus:border-accent placeholder:text-fg-muted placeholder:font-sans" />
            <p className="mt-1.5 text-mini text-fg-muted leading-snug">
              Point the panel at a project directory and every seat with tools reads there.
            </p>
          </div>

          <div className="mt-6">
            <div className="flex items-center justify-between mb-2.5">
              <label className="text-cap font-medium text-fg-2">The panel · {seats.length} seats</label>
              <Button size="sm" className="shrink-0 whitespace-nowrap" icon={Sparkles} loading={suggestMut.isPending} onClick={suggest} disabled={!question.trim() || suggestMut.isPending}>
                {suggestMut.isPending ? 'Suggesting…' : 'Suggest from question'}
              </Button>
            </div>
            {seats.length === 0 ? (
              <div className="text-center text-body text-fg-muted border border-dashed border-line rounded-xl py-8">
                {showTemplates ? 'Pick a template or suggest a panel from your question.' : 'Suggest a panel from your question.'}
              </div>
            ) : (
              <SeatEditor seats={seats} onChange={setSeats} models={models} council={council} question={question} />
            )}
          </div>

          <div className="flex gap-6 mt-7 flex-wrap">
            <div className="flex-1 min-w-[220px]">
              <label className="block text-cap font-medium text-fg-2 mb-2">Workflow</label>
              <div className="flex bg-surface-2 rounded-lg p-0.5">
                {WORKFLOWS.map(w => (
                  <button key={w} type="button" aria-pressed={workflow === w} onClick={() => setWorkflow(w)}
                    className={`${TOUCH_HIT} flex-1 text-cap font-semibold py-1.5 px-2 rounded-md transition-press active:scale-[0.97] ${workflow === w ? 'bg-surface text-fg' : 'text-fg-2 hover:text-fg'}`}>
                    {WORKFLOW_LABEL[w]}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-cap font-medium text-fg-2 mb-2">Max rounds</label>
              <div className="inline-flex items-center bg-[var(--bg-input)] border border-line rounded-lg overflow-hidden">
                <button type="button" aria-label="Fewer rounds" title="Fewer rounds" onClick={() => setRounds(r => Math.max(1, r - 1))}
                  className={`${TOUCH_HIT} w-9 h-9 text-fg-2 hover:bg-[var(--nav-hover-bg)] active:opacity-70`}><Minus className="w-4 h-4 mx-auto" /></button>
                <span className="w-9 text-center font-mono tabular-nums">{rounds}</span>
                <button type="button" aria-label="More rounds" title="More rounds" onClick={() => setRounds(r => Math.min(12, r + 1))}
                  className={`${TOUCH_HIT} w-9 h-9 text-fg-2 hover:bg-[var(--nav-hover-bg)] active:opacity-70`}><Plus className="w-4 h-4 mx-auto" /></button>
              </div>
              {seats.length > 0 && rounds > 8 && (
                <div className="mt-1.5 text-mini text-fg-muted max-w-[180px] leading-snug">
                  {seats.length} seats x {rounds} rounds = up to {seats.length * rounds} turns
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="border-t border-line bg-bg/80 backdrop-blur px-7 py-3 flex items-center gap-3">
        <div className="flex-1 text-cap text-fg-2">
          {seats.length} seats{seats.some(s => s.tools === 'full') && (
            <span className="inline-flex items-center gap-1 text-err">
              {' '}<ShieldAlert className="w-3 h-3" aria-hidden="true" />(1+ with full tools)
            </span>
          )} · {WORKFLOW_LABEL[workflow]}, up to {rounds} rounds
        </div>
        <Button variant="ghost" size="lg" onClick={() => void requestCancel()}>Cancel</Button>
        <Button variant="primary" size="lg" className="shrink-0 whitespace-nowrap" icon={Play} loading={busy} onClick={submit} disabled={!seats.length}>
          {busy ? 'Saving…' : submitLabel}
        </Button>
      </div>
    </div>
  );
}
