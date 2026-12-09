/**
 * Settings > Agents and tools: Subagent spawning, Knowledge graph,
 * Self-evolution. Until 2026-10-27 these three rendered below EVERY tab and
 * were absent from the jump nav; each is now one section in the nav.
 */
import { ToggleButton } from '../ui/ToggleButton';
import { FeatureToggle } from '../ui/FeatureToggle';
import { SaveButton } from '../ui/SaveButton';
import { Select } from '../ui/Field';
import { ContextCheckboxGrid } from '../ui/ContextCheckboxGrid';
import { CheckRow, NumberField } from './controls';
import { LABEL, SettingsBlock, SettingsSection } from './SettingsBlock';
import { SELF_EVOLUTION_KEYS } from './formSlices';
import type { FormHandle, KnowledgeGraphForm, SelfEvolutionForm, SlicedForm, SubagentForm } from './useSettingsPageForms';

const REFLECT_CONTEXTS = ['task', 'chat', 'live_assist', 'ralph'] as const;
const SUBAGENT_ENVS = ['tasks', 'chat', 'ralph', 'council'] as const;

export function SubagentsSection({ subagents }: { subagents: FormHandle<SubagentForm> }) {
  const f = subagents.form;
  return (
    <SettingsSection
      id="subagents"
      title="Subagent spawning"
      actions={<>
        <ToggleButton
          label="Subagent spawning"
          enabled={f.subagents_enabled}
          onChange={() => subagents.update({ subagents_enabled: !f.subagents_enabled })}
          labels={{ on: 'Enabled', off: 'Disabled' }}
        />
        <SaveButton dirty={subagents.dirty} isPending={subagents.mutation.isPending} onClick={subagents.save} />
      </>}
    >
      <SettingsBlock setting="subagents">
        <div className={`space-y-4 ${!f.subagents_enabled ? 'opacity-50 pointer-events-none' : ''}`}>
          <div className="space-y-2">
            <div id="settings-subagent-envs" className={LABEL}>Environments</div>
            <p className="text-xs text-fg-muted">Which environments can spawn sub-agents (needs the master switch on).</p>
            <div role="group" aria-labelledby="settings-subagent-envs" className="grid grid-cols-2 sm:grid-cols-4 gap-x-2">
              {SUBAGENT_ENVS.map(env => {
                const key = `subagents_in_${env}` as const;
                return (
                  <CheckRow
                    key={env}
                    checked={f[key]}
                    onChange={() => subagents.update({ [key]: !f[key] })}
                    className="text-xs text-fg-2"
                  >
                    {env}
                  </CheckRow>
                );
              })}
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <NumberField label="Max subagents" min={1} max={20} value={f.subagents_max} widthClass=""
              onChange={v => subagents.update({ subagents_max: v })} />
            <NumberField label="Max steps per subagent" min={1} max={100} value={f.subagents_max_steps} widthClass=""
              onChange={v => subagents.update({ subagents_max_steps: v })} />
            <NumberField label="Timeout (min)" min={1} max={120} value={f.subagents_timeout_minutes} widthClass=""
              onChange={v => subagents.update({ subagents_timeout_minutes: v })} />
            <NumberField label="Max depth" min={1} max={5} value={f.subagent_max_depth} widthClass=""
              onChange={v => subagents.update({ subagent_max_depth: v })} />
          </div>
          <FeatureToggle
            label="Use parent model"
            description="Sub-agents inherit the parent session's model instead of using the default."
            enabled={f.subagents_use_parent_model}
            onToggle={() => subagents.update({ subagents_use_parent_model: !f.subagents_use_parent_model })}
          />
        </div>
      </SettingsBlock>
    </SettingsSection>
  );
}

export function KnowledgeGraphSection({ knowledgeGraph }: { knowledgeGraph: FormHandle<KnowledgeGraphForm> }) {
  const f = knowledgeGraph.form;
  return (
    <SettingsSection
      id="knowledge-graph"
      title="Knowledge graph"
      actions={<>
        <ToggleButton
          label="Knowledge graph"
          enabled={f.enabled}
          onChange={() => knowledgeGraph.update({ enabled: !f.enabled })}
          labels={{ on: 'Enabled', off: 'Disabled' }}
        />
        <SaveButton dirty={knowledgeGraph.dirty} isPending={knowledgeGraph.mutation.isPending} onClick={knowledgeGraph.save} />
      </>}
    >
      <SettingsBlock setting="knowledgeGraph" description={f.enabled ? undefined : 'Off: no graph context or graph tools for any agent.'}>
        {f.enabled && (
          <div className="space-y-4">
            <ContextCheckboxGrid
              label="Auto-inject graph context"
              description="Automatically prepend relevant entities/relationships to agent prompts."
              values={f.auto_inject}
              onChange={ctx => knowledgeGraph.update({ auto_inject: { ...f.auto_inject, [ctx]: !f.auto_inject[ctx] } })}
            />
            <ContextCheckboxGrid
              label="Graph tools available"
              description="Which contexts get memory_graph_query and memory_enrich tools."
              values={f.tools_enabled}
              onChange={ctx => knowledgeGraph.update({ tools_enabled: { ...f.tools_enabled, [ctx]: !f.tools_enabled[ctx] } })}
            />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <CheckRow
                checked={f.llm_enrichment_enabled}
                onChange={() => knowledgeGraph.update({ llm_enrichment_enabled: !f.llm_enrichment_enabled })}
                className="text-body text-fg-2"
              >
                LLM enrichment (costs money)
              </CheckRow>
              <label className="flex items-center gap-2 text-body text-fg-2">
                Extraction on sync:
                <span className="w-44">
                  <Select
                    value={f.extraction_on_sync}
                    onChange={e => knowledgeGraph.update({ extraction_on_sync: e.target.value })}
                  >
                    <option value="rule">Rule-based (free)</option>
                    <option value="llm">LLM (costs money)</option>
                    <option value="both">Both</option>
                  </Select>
                </span>
              </label>
            </div>
          </div>
        )}
      </SettingsBlock>
    </SettingsSection>
  );
}

export function SelfEvolutionSection({ selfEvolution: form }: { selfEvolution: SlicedForm<SelfEvolutionForm> }) {
  // Every field but Insights per prompt, which saves from Context and memory.
  const selfEvolution = form.slice(SELF_EVOLUTION_KEYS);
  const f = selfEvolution.form;
  return (
    <SettingsSection
      id="self-evolution"
      title="Self-evolution"
      actions={<>
        <ToggleButton
          label="Self-evolution"
          enabled={f.enabled}
          onChange={() => selfEvolution.update({ enabled: !f.enabled })}
          labels={{ on: 'Enabled', off: 'Disabled' }}
        />
        <SaveButton dirty={selfEvolution.dirty} isPending={selfEvolution.mutation.isPending} onClick={selfEvolution.save} />
      </>}
    >
      <SettingsBlock
        setting="selfEvolution"
        description={f.enabled
          ? 'Insights per prompt is set and saved under Context and memory.'
          : 'Off: no insights are injected and no reflection runs.'}
      >
        {f.enabled && (
          <div className="space-y-4">
            <ContextCheckboxGrid
              label="Auto-inject insights"
              description="Automatically prepend relevant evolution insights to agent prompts."
              values={f.auto_inject}
              onChange={ctx => selfEvolution.update({ auto_inject: { ...f.auto_inject, [ctx]: !f.auto_inject[ctx] } })}
            />
            <ContextCheckboxGrid
              label="Insight tools available"
              description="Which contexts get the insight_feedback tool."
              values={f.tools_enabled}
              onChange={ctx => selfEvolution.update({ tools_enabled: { ...f.tools_enabled, [ctx]: !f.tools_enabled[ctx] } })}
            />
            <ContextCheckboxGrid
              label="Reflection contexts"
              description="Which session types trigger post-session reflection (insight generation)."
              values={f.reflect_contexts}
              onChange={ctx => selfEvolution.update({ reflect_contexts: { ...f.reflect_contexts, [ctx]: !f.reflect_contexts[ctx] } })}
              contexts={REFLECT_CONTEXTS}
            />
            <FeatureToggle
              label="User learning"
              description="After each session, append durable observations about the user to MEMORY/knowledge/personal/learnings.md."
              enabled={f.user_learning_enabled}
              onToggle={() => selfEvolution.update({ user_learning_enabled: !f.user_learning_enabled })}
            />
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <NumberField label="Max insights" min={1} max={500} value={f.max_insights} widthClass=""
                onChange={v => selfEvolution.update({ max_insights: v })} />
              <NumberField label="Max insight age (days)" min={1} max={365} value={f.max_insight_age_days} widthClass=""
                onChange={v => selfEvolution.update({ max_insight_age_days: v })} />
              <NumberField label="Injection max chars" min={100} max={10000} value={f.insight_injection_max_chars} widthClass=""
                onChange={v => selfEvolution.update({ insight_injection_max_chars: v })} />
              <NumberField label="Reflection timeout (ms)" min={30000} max={600000} step={10000} value={f.reflection_timeout_ms} widthClass=""
                onChange={v => selfEvolution.update({ reflection_timeout_ms: v })} />
            </div>
            <label className="flex items-center gap-2 text-body text-fg-2">
              Reflect min priority:
              <span className="w-28">
                <Select
                  value={f.reflect_min_priority}
                  onChange={e => selfEvolution.update({ reflect_min_priority: e.target.value })}
                >
                  <option value="Low">Low</option>
                  <option value="Medium">Medium</option>
                  <option value="High">High</option>
                </Select>
              </span>
            </label>
          </div>
        )}
      </SettingsBlock>
    </SettingsSection>
  );
}
