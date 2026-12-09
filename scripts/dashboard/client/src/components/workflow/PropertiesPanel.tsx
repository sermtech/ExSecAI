import { useState, useRef, type ReactNode } from 'react';
import { X, Trash2, Plus } from 'lucide-react';
import type { Node } from '@xyflow/react';
import type { BranchNodeData, GateNodeData, PhaseNodeData } from '../../lib/workflow-editor-utils';
import { BRANCH_MODES, branchModeFile } from '../../lib/workflow-editor-utils';
import type { WorkflowBranchMode } from '../../lib/types';
import ModelPicker from '../ModelPicker';
import { useModels } from '../../hooks/useModels';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Field, Input, Select } from '../ui/Field';

interface PropertiesPanelProps {
  node: Node | null;
  agents: Array<{ name: string; path: string }>;
  onUpdate: (nodeId: string, data: Record<string, unknown>) => void;
  onDelete: (nodeId: string) => void;
  onEditPersona: (personaPath: string) => void;
  /** Adds a branch to a phase. The canvas has a "+" node for this, too small to hit on a phone. */
  onAddBranch: (phaseId: string) => void;
  onClose: () => void;
  /** The branch "..." menu (the touch path of the right-click menu), shown in a branch's header. */
  branchActions?: ReactNode;
}

/**
 * Beside the canvas from lg up; below it, stacked under the canvas at full width
 * (a 288px column left a phone canvas 142px wide).
 */
const PANEL_CLASS =
  'w-72 shrink-0 border-l border-line bg-bg p-4 overflow-y-auto ' +
  'max-lg:w-full max-lg:max-h-none max-lg:overflow-visible max-lg:border-l-0 max-lg:border-t';

function PanelHeader({ title, onClose, children }: { title: string; onClose: () => void; children?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 mb-4">
      <h3 className="text-body font-semibold text-fg">{title}</h3>
      <div className="flex items-center gap-1">
        {children}
        <IconButton icon={X} label="Close panel" onClick={onClose} />
      </div>
    </div>
  );
}

export default function PropertiesPanel({ node, agents, onUpdate, onDelete, onEditPersona, onAddBranch, onClose, branchActions }: PropertiesPanelProps) {
  if (!node) return null;

  const type = node.type;

  if (type === 'branch') return (
    <BranchProperties
      key={node.id}
      node={node}
      agents={agents}
      onUpdate={onUpdate}
      onDelete={onDelete}
      onEditPersona={onEditPersona}
      onAddBranch={onAddBranch}
      onClose={onClose}
      branchActions={branchActions}
    />
  );

  if (type === 'gate') return (
    <GateProperties
      key={node.id}
      node={node}
      onUpdate={onUpdate}
      onDelete={onDelete}
      onClose={onClose}
    />
  );

  if (type === 'phase') return (
    <PhaseProperties
      key={node.id}
      node={node}
      onUpdate={onUpdate}
      onDelete={onDelete}
      onAddBranch={onAddBranch}
      onClose={onClose}
    />
  );

  return null;
}

// ---------------------------------------------------------------------------
// Branch properties
// ---------------------------------------------------------------------------

function BranchProperties({ node, agents, onUpdate, onDelete, onEditPersona, onClose, branchActions }: PropertiesPanelProps & { node: Node }) {
  const d = node.data as unknown as BranchNodeData;
  const [name, setName] = useState(d.label);
  const [agent, setAgent] = useState(d.agent);
  const [persona, setPersona] = useState(d.agentPersona || '');
  const [mode, setMode] = useState<WorkflowBranchMode>(d.mode ?? 'prd');
  const [maxIter, setMaxIter] = useState(d.maxIterations);
  const [timeout, setTimeout] = useState(Math.round(d.timeout / 60000));
  const modelRef = useRef<string | null>(d.model || null);
  const [model, setModel] = useState<string | null>(d.model || null);
  const { models } = useModels();

  // `overrides` carries the value a <select> was just changed to. Without it the
  // save would send the state read at RENDER time -- the setter has not applied
  // yet -- so the picked value would not reach the node until some other field
  // happened to blur.
  function save(overrides: Record<string, unknown> = {}) {
    onUpdate(node.id, {
      label: name,
      agent,
      agentPersona: persona || null,
      mode,
      maxIterations: maxIter,
      timeout: timeout * 60000,
      model: modelRef.current,
      ...overrides,
    });
  }

  return (
    <div className={PANEL_CLASS}>
      <PanelHeader title="Branch properties" onClose={onClose}>{branchActions}</PanelHeader>

      <div className="space-y-3">
        <Field label="Name">
          <Input value={name} onChange={e => setName(e.target.value)} onBlur={() => save()} />
        </Field>

        <Field label="Agent">
          <Select value={agent} onChange={e => { setAgent(e.target.value); save({ agent: e.target.value }); }}>
            <option value="pi">pi</option>
            <option value="claude">claude</option>
            <option value="generic">generic</option>
          </Select>
        </Field>

        <Field label="Loop mode">
          <Select value={mode}
            onChange={e => {
              const next = e.target.value as WorkflowBranchMode;
              setMode(next);
              save({ mode: next });
            }}>
            {BRANCH_MODES.map(m => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </Select>
          <p className="text-micro text-fg-2 mt-1 leading-snug">
            {BRANCH_MODES.find(m => m.value === mode)?.help}
          </p>
          <p className="text-micro text-fg-2 mt-1 leading-snug">
            This branch will need{' '}
            <span className="font-mono">{branchModeFile(d.branchId, mode)}</span>.
          </p>
        </Field>

        <Group label="Persona">
          <div className="flex gap-1 coarse:gap-2">
            <Select aria-label="Persona" className="flex-1 min-w-0" value={persona} onChange={e => { setPersona(e.target.value); save({ agentPersona: e.target.value || null }); }}>
              <option value="">(none)</option>
              {agents.map(a => (
                <option key={a.path} value={a.path}>{a.name}</option>
              ))}
            </Select>
            {persona && (
              <Button onClick={() => onEditPersona(persona)}>Edit</Button>
            )}
          </div>
        </Group>

        {agent === 'pi' && (
          <Group label="Model">
            <ModelPicker
              value={model}
              onChange={spec => {
                modelRef.current = spec;
                setModel(spec);
                save();
              }}
              models={models}
              placeholder="Global default"
              compact
            />
          </Group>
        )}

        <Field label="Max iterations">
          <Input type="number" min={1} max={100} value={maxIter}
            onChange={e => setMaxIter(parseInt(e.target.value, 10) || 10)}
            onBlur={() => save()} />
        </Field>

        <Field label="Timeout (min)">
          <Input type="number" min={1} max={120} value={timeout}
            onChange={e => setTimeout(parseInt(e.target.value, 10) || 30)}
            onBlur={() => save()} />
        </Field>

        <Button variant="secondary" icon={Trash2} className="mt-4" onClick={() => onDelete(node.id)}>
          Delete branch
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Gate properties
// ---------------------------------------------------------------------------

function GateProperties({ node, onUpdate, onDelete, onClose }: { node: Node; onUpdate: PropertiesPanelProps['onUpdate']; onDelete: PropertiesPanelProps['onDelete']; onClose: () => void }) {
  const d = node.data as unknown as GateNodeData;
  const [criteria, setCriteria] = useState<string[]>(d.criteria);
  const [actionOnFail, setActionOnFail] = useState(d.actionOnFail);
  const [maxRetries, setMaxRetries] = useState(d.maxRetries);
  const [verifyCmd, setVerifyCmd] = useState(d.verifyCmd || '');

  function save() {
    // An empty box means "no verifier" -- never an empty command, which the
    // server would run and score as a failed verifier.
    onUpdate(node.id, { criteria, actionOnFail, maxRetries, verifyCmd: verifyCmd.trim() || null });
  }

  function addCriterion() {
    setCriteria([...criteria, '']);
  }

  function updateCriterion(i: number, val: string) {
    const updated = [...criteria];
    updated[i] = val;
    setCriteria(updated);
  }

  function removeCriterion(i: number) {
    setCriteria(criteria.filter((_, idx) => idx !== i));
  }

  return (
    <div className={PANEL_CLASS}>
      <PanelHeader title="Gate properties" onClose={onClose} />

      <div className="space-y-3">
        <Group label="Criteria">
          {criteria.map((c, i) => (
            <div key={i} className="flex gap-1 coarse:gap-2 mb-1 coarse:mb-2">
              <Input value={c}
                aria-label={`Criterion ${i + 1}`}
                onChange={e => updateCriterion(i, e.target.value)}
                onBlur={save}
                className="flex-1 min-w-0"
                placeholder="Criterion..." />
              <IconButton icon={X} label={`Remove criterion ${i + 1}`} onClick={() => { removeCriterion(i); save(); }} />
            </div>
          ))}
          <Button variant="ghost" size="sm" icon={Plus} onClick={addCriterion}>Add criterion</Button>
        </Group>

        <Field label="Verify command">
          <Input value={verifyCmd}
            onChange={e => setVerifyCmd(e.target.value)}
            onBlur={save}
            className="font-mono"
            placeholder="e.g. npm test" />
          <p className="text-micro text-fg-2 mt-1 leading-snug">
            Runs in the workflow directory before the judge. Exit 0 passes; any other
            exit fails the gate and skips the judge. Leave empty for no check.
          </p>
          <p className="text-micro text-fg-2 mt-1 leading-snug">
            Split on spaces and run with no shell, so there is no quoting, no pipes and
            no redirection. <span className="font-mono">npm test</span> and{' '}
            <span className="font-mono">node scripts/check.js</span> work;{' '}
            <span className="font-mono">node -e "..."</span> does not.
          </p>
        </Field>

        <Field label="On fail">
          <Select value={actionOnFail}
            onChange={e => { setActionOnFail(e.target.value); save(); }}>
            <option value="retry_branch">Retry branches</option>
            <option value="halt">Halt workflow</option>
          </Select>
        </Field>

        <Field label="Max retries">
          <Input type="number" min={0} max={10} value={maxRetries}
            onChange={e => setMaxRetries(parseInt(e.target.value, 10) || 0)}
            onBlur={save} />
        </Field>

        <Button variant="secondary" icon={Trash2} className="mt-4" onClick={() => onDelete(node.id)}>
          Delete gate
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Phase properties
// ---------------------------------------------------------------------------

function PhaseProperties({ node, onUpdate, onDelete, onAddBranch, onClose }: { node: Node; onUpdate: PropertiesPanelProps['onUpdate']; onDelete: PropertiesPanelProps['onDelete']; onAddBranch: PropertiesPanelProps['onAddBranch']; onClose: () => void }) {
  const d = node.data as unknown as PhaseNodeData;
  const [name, setName] = useState(d.label);

  function save() {
    onUpdate(node.id, { label: name });
  }

  return (
    <div className={PANEL_CLASS}>
      <PanelHeader title="Phase properties" onClose={onClose} />

      <div className="space-y-3">
        <Field label="Name">
          <Input value={name} onChange={e => setName(e.target.value)} onBlur={save} />
        </Field>

        <Button icon={Plus} onClick={() => onAddBranch(d.phaseId)}>Add branch</Button>

        <div>
          <Button variant="secondary" icon={Trash2} className="mt-4" onClick={() => onDelete(node.id)}>
            Delete phase
          </Button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Label for a control group (ui Field wires one id to one control, so a field
// with several controls, or a control that is not an Input/Select, uses this)
// ---------------------------------------------------------------------------

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label}>
      <div className="text-body font-medium text-fg-2 mb-1">{label}</div>
      {children}
    </div>
  );
}
