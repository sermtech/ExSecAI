import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileText, Repeat, Columns3, Target, X, ChevronRight, type LucideIcon } from 'lucide-react';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import ModelPicker from '../ModelPicker';
import ClaudeCodeModelInput from '../ClaudeCodeModelInput';
import { useModels } from '../../hooks/useModels';
import {
  useRalphLoopTemplates, useCreateRalphLoop,
} from '../../hooks/useRalphLoops';
import type { RalphLoop, RalphTemplate } from '../../lib/types';
import MarkdownEditor from '../markdown/MarkdownEditor';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Field, Input, Select } from '../ui/Field';
import { TouchCheckbox } from '../ui/TouchCheckbox';
import { Icon } from '../ui/Icon';

type LoopMode = 'prd' | 'evolve' | 'gan' | 'goal';

/** Collapsible guardrails editor panel used by the evolve and goal steps. */
function GuardrailsPanel({ expanded, onToggle, content, onChange }: {
  expanded: boolean;
  onToggle: () => void;
  content: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="border-t border-line">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="flex w-full items-center gap-1.5 px-5 py-2 coarse:min-h-11 text-left text-cap text-fg-muted hover:text-fg-2 transition-colors active:opacity-70"
      >
        <ChevronRight className={`w-3.5 h-3.5 transition-transform ${expanded ? 'rotate-90' : ''}`} aria-hidden="true" />
        Guardrails (optional)
      </button>
      {expanded && (
        <div className="h-[150px] border-t border-line">
          <MarkdownEditor
            content={content}
            onChange={onChange}
            filePath="guardrails.md"
            modeKey="ralph-new-guardrails"
            className="h-full !rounded-none !border-0"
          />
        </div>
      )}
    </div>
  );
}

function buildBlankPrd(name: string): string {
  const branch = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return [
    `# PRD: ${name}`,
    `Branch: ralph/${branch}`,
    '',
    '## Overview',
    '',
    '',
    '## Success Criteria',
    '- ',
    '',
    '## Verification',
    'Command: npm test',
    'Method: test',
    '',
    '## Stories',
    '',
    '### US-001: First story [Priority: 1]',
    'Description here.',
    '',
    '**Acceptance Criteria:**',
    '- [ ] First criterion',
    '- [ ] Second criterion',
    '',
    '---',
    '',
  ].join('\n');
}

const BLANK_EVOLVE = `## Goal

## Verification
- [ ]

## Constraints

## Context
`;

// The parser reads exactly Goal, Success Criteria, Verification OR Preflight,
// Constraints, Context and Recon; any other heading is silently dropped
// (exsecai-ralph SKILL.md, scripts/ralph/examples/goal-template/goal.md).
const BLANK_GOAL = `## Goal
What you want, in one paragraph. What, not how.

## Success Criteria
- One thing a script or a reviewer could check

## Constraints
- What it must not do

## Context
`;

/**
 * The two sections POST /api/ralph-loops refuses a goal loop without
 * (ralph-loop-service#_createGoalLoop). Checked here only so the Create button can
 * say what is missing before the round trip; the server stays the gate.
 */
function missingGoalSections(content: string): string[] {
  const missing: string[] = [];
  if (!/^## Goal/m.test(content)) missing.push('## Goal');
  if (!/^## Success Criteria/m.test(content)) missing.push('## Success Criteria');
  return missing;
}

const MODES: { mode: LoopMode; icon: LucideIcon; title: string; text: string }[] = [
  { mode: 'prd', icon: FileText, title: 'PRD loop', text: 'Story-driven development with checkboxes and user stories. The agent works through each story until all acceptance criteria are met.' },
  { mode: 'evolve', icon: Repeat, title: 'Evolve loop', text: 'Self-improving ratchet with an external evaluator. The score only goes up; regressions are reverted.' },
  { mode: 'gan', icon: Columns3, title: 'GAN loop', text: 'Generator plus critic. A separate read-only critic reviews each story, catches bugs and AI slop, and forces another pass until it passes.' },
  { mode: 'goal', icon: Target, title: 'Goal loop', text: 'Open-ended goal with success criteria and no checkboxes. Done when the agent, or an LLM judge, finds the criteria met.' },
];

const CARD = 'rounded-lg p-4 text-left border border-line bg-surface hover:bg-[var(--nav-hover-bg)] hover:border-line-strong transition-press active:scale-[0.97]';

export function NewLoopFlow({ onClose, defaultDirectory }: { onClose: () => void; defaultDirectory?: string }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);

  /*
   * No Escape handler, deliberately. By step 2 this wizard holds a whole PRD or
   * evolve spec typed into a Markdown editor, with no draft persistence and no
   * discard confirmation, so one stray Escape would destroy the most work of
   * any surface in the app. Closing stays a scrim click or the explicit X.
   */

  const [mode, setMode] = useState<LoopMode | null>(null);
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [directory, setDirectory] = useState(defaultDirectory || '');
  const [agent, setAgent] = useState<RalphLoop['agent']>('pi');
  const [maxIterations, setMaxIterations] = useState(10);
  const [prdContent, setPrdContent] = useState('');
  const [evolveContent, setEvolveContent] = useState(BLANK_EVOLVE);
  const [goalContent, setGoalContent] = useState(BLANK_GOAL);
  const [goalJudge, setGoalJudge] = useState(false);
  const [guardrailsContent, setGuardrailsContent] = useState('');
  const [stuckThreshold, setStuckThreshold] = useState(3);
  const [showGuardrails, setShowGuardrails] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState<string | null>(null);
  const [ganRuntime, setGanRuntime] = useState<'pi' | 'claude-code'>('pi');
  const [ganCriticEnabled, setGanCriticEnabled] = useState(true);
  const { data: templates } = useRalphLoopTemplates();
  const createMut = useCreateRalphLoop();
  const { models } = useModels();
  const [model, setModel] = useState<string | null>(null);
  const [category, setCategory] = useState('');

  const goalMissing = missingGoalSections(goalContent);

  const handleCreate = () => {
    if (!name || !directory) return;
    if (mode === 'evolve') {
      if (!evolveContent.trim()) return;
      createMut.mutate(
        { name, directory, agent, maxIterations, mode: 'evolve', evolveContent, guardrailsContent: guardrailsContent || undefined, model: model || undefined, stuckThreshold, category: category || undefined },
        { onSuccess: () => onClose() },
      );
    } else if (mode === 'goal') {
      if (goalMissing.length > 0) return;
      createMut.mutate(
        { name, directory, agent, maxIterations, mode: 'goal', goalContent, judge: goalJudge, guardrailsContent: guardrailsContent || undefined, model: model || undefined, stuckThreshold, category: category || undefined },
        { onSuccess: () => onClose() },
      );
    } else if (mode === 'gan') {
      if (!prdContent.trim()) return;
      createMut.mutate(
        { name, directory, agent, maxIterations, mode: 'gan', prdContent, model: model || undefined, category: category || undefined, runtime: ganRuntime, criticEnabled: ganCriticEnabled },
        { onSuccess: () => onClose() },
      );
    } else {
      if (!prdContent.trim()) return;
      createMut.mutate(
        { name, directory, agent, maxIterations, prdContent, model: model || undefined, category: category || undefined },
        { onSuccess: () => onClose() },
      );
    }
  };

  const handleTemplateSelect = (tpl: RalphTemplate) => {
    setSelectedTemplate(tpl.filename);
    setPrdContent(tpl.content);
    setStep(3);
  };

  const handleModeSelect = (m: LoopMode) => {
    setMode(m);
    setAgent(m === 'evolve' ? 'claude' : 'pi');
    setMaxIterations(10);
    setStep(1);
  };

  const totalSteps = mode === 'evolve' || mode === 'goal' ? 2 : 3;
  const nextLabel = mode === 'evolve' ? 'Next: evolve definition'
    : mode === 'goal' ? 'Next: goal definition'
      : mode === 'gan' ? 'Next: PRD content' : 'Next: choose PRD';

  return createPortal(
    <div className="fixed inset-0 bg-scrim flex items-center justify-center z-modal p-4 max-sm:p-0" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-loop-flow-title"
        className="rounded-xl border border-line bg-surface-2 w-full max-w-2xl max-h-[85vh] flex flex-col max-sm:h-[100dvh] max-sm:max-h-none max-sm:rounded-none max-sm:border-0"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 pl-5 pr-2 py-2 border-b border-line">
          <h2 id="new-loop-flow-title" className="text-note font-semibold text-fg">
            New Ralph loop {step > 0 && <span className="font-normal text-fg-muted">· Step <span className="font-mono tabular-nums">{step}/{totalSteps}</span></span>}
          </h2>
          <IconButton icon={X} label="Close" variant="ghost" onClick={onClose} />
        </div>

        {/* Step 0: Mode selection */}
        {step === 0 && (
          <div className="p-5 space-y-4 overflow-y-auto">
            <p className="text-body text-fg-2">Choose the loop type:</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {MODES.map(m => (
                <button key={m.mode} type="button" onClick={() => handleModeSelect(m.mode)} className={CARD}>
                  <span className="flex items-center gap-2 mb-1.5">
                    <Icon icon={m.icon} size="sm" className="text-fg-2" />
                    <span className="text-body font-semibold text-fg">{m.title}</span>
                  </span>
                  <span className="block text-cap text-fg-muted leading-relaxed">{m.text}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Step 1: Basic config */}
        {step === 1 && (
          <div className="p-5 space-y-4 overflow-y-auto">
            <Field label="Name">
              <Input
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder={mode === 'evolve' ? 'e.g. Migrate to ESM' : 'e.g. Auth feature'}
              />
            </Field>
            <Field label="Target directory" help={defaultDirectory ? 'Locked to the workspace directory' : 'Full path to the project directory'}>
              <Input
                value={directory}
                onChange={e => setDirectory(e.target.value)}
                placeholder="e.g. C:/Projects/my-app"
                readOnly={!!defaultDirectory}
                className={`font-mono ${defaultDirectory ? 'opacity-60 cursor-not-allowed' : ''}`}
              />
            </Field>
            <div className="grid grid-cols-2 gap-4">
              {mode !== 'gan' && (
                <Field label="Agent">
                  <Select value={agent} onChange={e => setAgent(e.target.value as RalphLoop['agent'])}>
                    <option value="pi">Pi</option>
                    <option value="claude">Claude</option>
                    <option value="generic">Generic CLI</option>
                  </Select>
                </Field>
              )}
              {mode === 'gan' && (
                <div>
                  <div className="block text-body font-medium text-fg-2 mb-1" id="new-loop-engine">Engine</div>
                  <div role="group" aria-labelledby="new-loop-engine" className="flex gap-1.5">
                    {([
                      { k: 'pi', label: 'Pi SDK' },
                      { k: 'claude-code', label: 'Claude Code' },
                    ] as const).map(opt => (
                      <Button
                        key={opt.k}
                        size="sm"
                        variant="secondary"
                        pressed={ganRuntime === opt.k}
                        className="flex-1"
                        onClick={() => {
                          setGanRuntime(opt.k);
                          setAgent(opt.k === 'claude-code' ? 'claude' : 'pi');
                          setModel(null);
                        }}
                      >
                        {opt.label}
                      </Button>
                    ))}
                  </div>
                  <p className="text-cap text-fg-muted mt-1">The critic always runs with Claude Code read-only tools.</p>
                </div>
              )}
              <Field label="Max iterations">
                <Input
                  type="number"
                  value={maxIterations}
                  onChange={e => setMaxIterations(parseInt(e.target.value) || 10)}
                  min={1}
                  max={200}
                  className="font-mono tabular-nums"
                />
              </Field>
            </div>
            {agent === 'pi' && (
              <div>
                <div className="block text-body font-medium text-fg-2 mb-1">Model override (Pi only)</div>
                <ModelPicker
                  value={model}
                  onChange={setModel}
                  models={models}
                  placeholder="Use global default"
                />
              </div>
            )}
            {agent === 'claude' && (
              <div>
                <div className="block text-body font-medium text-fg-2 mb-1">Model (Claude Code)</div>
                <ClaudeCodeModelInput value={model} onChange={setModel} />
              </div>
            )}
            {(mode === 'evolve' || mode === 'goal') && (
              <Field label="Stuck threshold" help="Consecutive no-progress iterations before halting">
                <Input
                  type="number"
                  value={stuckThreshold}
                  onChange={e => setStuckThreshold(parseInt(e.target.value) || 3)}
                  min={1}
                  max={20}
                  className="font-mono tabular-nums"
                />
              </Field>
            )}
            <Field label="Category (optional)" help="A tag for filtering and sorting loops">
              <Input
                value={category}
                onChange={e => setCategory(e.target.value)}
                placeholder="e.g. Lectures, Business, Trading"
              />
            </Field>

            {mode === 'gan' && (
              <label className="flex items-center justify-between gap-3 pt-3 border-t border-line">
                <span>
                  <span className="block text-body font-medium text-fg-2">Critic enabled</span>
                  <span className="block text-cap text-fg-muted">Run the adversarial critic after each generator pass</span>
                </span>
                <TouchCheckbox checked={ganCriticEnabled} onChange={setGanCriticEnabled} />
              </label>
            )}

            <div className="flex justify-between pt-2">
              <Button variant="ghost" onClick={() => setStep(0)}>Back</Button>
              <Button variant="primary" onClick={() => setStep(2)} disabled={!name || !directory}>
                {nextLabel}
              </Button>
            </div>
          </div>
        )}

        {/* Step 2 (PRD / GAN): Template picker */}
        {step === 2 && (mode === 'prd' || mode === 'gan') && (
          <div className="p-5 space-y-4 overflow-y-auto">
            <p className="text-body text-fg-2">Pick a template or start blank:</p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => { setPrdContent(buildBlankPrd(name)); setStep(3); }}
                className={CARD}
              >
                <span className="block text-body font-semibold text-fg mb-1">Blank template</span>
                <span className="block text-cap text-fg-muted">Start with a minimal PRD skeleton</span>
              </button>

              {templates?.map(tpl => (
                <button
                  key={tpl.filename}
                  type="button"
                  aria-pressed={selectedTemplate === tpl.filename}
                  onClick={() => handleTemplateSelect(tpl)}
                  className={`${CARD} ${selectedTemplate === tpl.filename ? '!border-line-strong bg-surface-2' : ''}`}
                >
                  <span className="block text-body font-semibold text-fg mb-1">{tpl.name}</span>
                  <span className="block text-cap text-fg-muted mb-2">{tpl.description}</span>
                  <span className="block text-cap text-fg-muted"><span className="font-mono tabular-nums">{tpl.storyCount}</span> stories</span>
                </button>
              ))}
            </div>

            <div className="flex justify-between pt-2">
              <Button variant="ghost" onClick={() => setStep(1)}>Back</Button>
            </div>
          </div>
        )}

        {/* Step 2 (Evolve): Evolve definition editor */}
        {step === 2 && mode === 'evolve' && (
          <div className="flex flex-col flex-1 min-h-0">
            <div className="flex-1 min-h-[250px]">
              <MarkdownEditor
                content={evolveContent}
                onChange={setEvolveContent}
                filePath="evolve.md"
                modeKey="ralph-new-evolve"
                className="h-full !rounded-none !border-0"
              />
            </div>
            <GuardrailsPanel
              expanded={showGuardrails}
              onToggle={() => setShowGuardrails(!showGuardrails)}
              content={guardrailsContent}
              onChange={setGuardrailsContent}
            />
            <div className="flex justify-between px-5 py-3 border-t border-line">
              <Button variant="ghost" onClick={() => setStep(1)}>Back</Button>
              <Button variant="primary" onClick={handleCreate} disabled={createMut.isPending || !evolveContent.trim()}>
                {createMut.isPending ? 'Creating...' : 'Create evolve loop'}
              </Button>
            </div>
          </div>
        )}

        {/* Step 2 (Goal): goal.md editor + how "done" is decided */}
        {step === 2 && mode === 'goal' && (
          <div className="flex flex-col flex-1 min-h-0">
            <div className="flex-1 min-h-[250px]">
              <MarkdownEditor
                content={goalContent}
                onChange={setGoalContent}
                filePath="goal.md"
                modeKey="ralph-new-goal"
                className="h-full !rounded-none !border-0"
              />
            </div>
            <label className="flex items-center justify-between gap-3 px-5 py-2 border-t border-line">
              <span>
                <span className="block text-body font-medium text-fg-2">Use an LLM judge</span>
                <span className="block text-cap text-fg-muted">A separate model checks the success criteria before the loop counts as done. Off: the agent's own claim decides.</span>
              </span>
              <TouchCheckbox checked={goalJudge} onChange={setGoalJudge} aria-label="Use an LLM judge" />
            </label>
            <GuardrailsPanel
              expanded={showGuardrails}
              onToggle={() => setShowGuardrails(!showGuardrails)}
              content={guardrailsContent}
              onChange={setGuardrailsContent}
            />
            <div className="flex items-center justify-between gap-3 px-5 py-3 border-t border-line">
              <Button variant="ghost" onClick={() => setStep(1)}>Back</Button>
              <span className="flex items-center gap-3 min-w-0">
                {goalMissing.length > 0 && (
                  <span className="text-cap text-warn min-w-0">goal.md needs a "{goalMissing[0]}" section</span>
                )}
                <Button variant="primary" onClick={handleCreate} disabled={createMut.isPending || goalMissing.length > 0}>
                  {createMut.isPending ? 'Creating...' : 'Create goal loop'}
                </Button>
              </span>
            </div>
          </div>
        )}

        {/* Step 3 (PRD / GAN): PRD editor */}
        {step === 3 && (mode === 'prd' || mode === 'gan') && (
          <div className="flex flex-col flex-1 min-h-0">
            <div className="flex-1 min-h-[300px]">
              <MarkdownEditor
                content={prdContent}
                onChange={setPrdContent}
                filePath="prd.md"
                modeKey="ralph-new-prd"
                className="h-full !rounded-none !border-0"
              />
            </div>
            <div className="flex justify-between px-5 py-3 border-t border-line">
              <Button variant="ghost" onClick={() => setStep(2)}>Back</Button>
              <Button variant="primary" onClick={handleCreate} disabled={createMut.isPending || !prdContent.trim()}>
                {createMut.isPending ? 'Creating...' : mode === 'gan' ? 'Create GAN loop' : 'Create loop'}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
