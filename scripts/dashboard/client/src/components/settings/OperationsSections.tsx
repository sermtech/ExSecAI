/**
 * Settings > General, second half: Budget and operations, Evaluation.
 */
import { useState } from 'react';
import { AlertTriangle, Check, Plus } from 'lucide-react';
import { ToggleButton } from '../ui/ToggleButton';
import { FeatureToggle } from '../ui/FeatureToggle';
import { SaveButton } from '../ui/SaveButton';
import { Button } from '../ui/Button';
import { Field, Input } from '../ui/Field';
import { NumberField, RemovableChip } from './controls';
import { pillClass } from './pill';
import { LABEL, SettingsBlock, SettingsSection } from './SettingsBlock';
import { ADVANCED_FEATURE_TOGGLES, GENERAL_SLICES } from './formSlices';
import { ALL_DAYS, type FormHandle, type SlicedForm } from './useSettingsPageForms';
import type { HeartbeatConfig, SettingsConfig } from '../../lib/types';

function Warning({ children }: { children: string }) {
  return (
    <div className="flex items-center gap-2 text-xs text-warn">
      <AlertTriangle aria-hidden="true" className="w-4 h-4 shrink-0" />
      <span>{children}</span>
    </div>
  );
}

export function BudgetSection({ general, heartbeat }: {
  general: SlicedForm<SettingsConfig>;
  heartbeat: FormHandle<HeartbeatConfig>;
}) {
  const g = general.form;
  const hb = heartbeat.form;
  // Each block saves only its own fields (formSlices.ts).
  const budget = general.slice(GENERAL_SLICES.dailyBudget);
  const advanced = general.slice(GENERAL_SLICES.advanced);

  function toggleDay(day: string) {
    // Guard against a partial heartbeat config from the server (active_days may
    // be null/absent), which otherwise crashes the whole Settings page.
    const current = hb.active_days ?? [];
    heartbeat.update({ active_days: current.includes(day) ? current.filter(d => d !== day) : [...current, day] });
  }

  return (
    <SettingsSection id="budget" title="Budget and operations">
      <SettingsBlock
        title="Daily cost budget"
        setting="dailyBudget"
        description="Maximum daily spend for automated tasks. The supervisor stops processing when it is reached."
        actions={<>
          <ToggleButton
            label="Daily cost budget"
            enabled={g.daily_cost_budget_enabled}
            onChange={() => budget.update({ daily_cost_budget_enabled: !g.daily_cost_budget_enabled })}
            labels={{ on: 'Enabled', off: 'Disabled' }}
          />
          <SaveButton dirty={budget.dirty} isPending={budget.mutation.isPending} onClick={budget.save} />
        </>}
      >
        <NumberField
          label="Budget amount (USD)"
          integer={false}
          value={g.daily_cost_budget_usd}
          onChange={v => budget.update({ daily_cost_budget_usd: v })}
          disabled={!g.daily_cost_budget_enabled}
          min={0.01}
          step={0.5}
        />
        {!g.daily_cost_budget_enabled && (
          <Warning>Budget enforcement is disabled -- tasks will run with no cost limit.</Warning>
        )}
      </SettingsBlock>

      <SettingsBlock
        title="Heartbeat"
        setting="heartbeat"
        description="A periodic health check."
        actions={<>
          <ToggleButton
            label="Heartbeat"
            enabled={hb.enabled}
            onChange={() => heartbeat.update({ enabled: !hb.enabled })}
            labels={{ on: 'Enabled', off: 'Disabled' }}
          />
          <SaveButton dirty={heartbeat.dirty} isPending={heartbeat.mutation.isPending} onClick={heartbeat.save} />
        </>}
      >
        <NumberField
          label="Check every (minutes)"
          help="How often the check runs (minimum 5 minutes)."
          value={hb.interval_minutes}
          onChange={v => heartbeat.update({ interval_minutes: v })}
          disabled={!hb.enabled}
          min={5}
          step={5}
        />
        <Field label="Active hours" help="The heartbeat only runs between these times (HH:MM, 24h).">
          <div className="flex items-center gap-2">
            <div className="w-24">
              <Input
                type="text"
                aria-label="Active hours start"
                value={hb.active_hours_start}
                onChange={e => heartbeat.update({ active_hours_start: e.target.value })}
                disabled={!hb.enabled}
                placeholder="07:00"
                className="font-mono"
              />
            </div>
            <span className="text-body text-fg-muted">to</span>
            <div className="w-24">
              <Input
                type="text"
                id="settings-active-hours-end"
                aria-label="Active hours end"
                value={hb.active_hours_end}
                onChange={e => heartbeat.update({ active_hours_end: e.target.value })}
                disabled={!hb.enabled}
                placeholder="20:00"
                className="font-mono"
              />
            </div>
          </div>
        </Field>
        <div className="space-y-1.5">
          <div id="settings-active-days" className={LABEL}>Active days</div>
          <div role="group" aria-labelledby="settings-active-days" className="flex flex-wrap gap-1.5 coarse:gap-2">
            {ALL_DAYS.map(day => {
              const on = (hb.active_days ?? []).includes(day);
              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleDay(day)}
                  disabled={!hb.enabled}
                  className={pillClass(on, !hb.enabled)}
                >
                  {on && <Check aria-hidden="true" className="w-3 h-3" />}
                  {day}
                </button>
              );
            })}
          </div>
        </div>
        {!hb.enabled && <Warning>Heartbeat is paused -- no periodic health checks will run.</Warning>}
      </SettingsBlock>

      <SettingsBlock
        title="Advanced"
        setting="advanced"
        description="Concurrency, locks and supervisor switches."
        actions={<SaveButton dirty={advanced.dirty} isPending={advanced.mutation.isPending} onClick={advanced.save} />}
      >
        <div className="space-y-1.5">
          <FeatureToggle
            label="Limit parallel tasks"
            description="Maximum number of tasks that can run at once. Off means unlimited."
            enabled={!!g.max_concurrent_tasks_enabled}
            onToggle={() => advanced.update({ max_concurrent_tasks_enabled: !g.max_concurrent_tasks_enabled })}
          />
          {g.max_concurrent_tasks_enabled && (
            <NumberField
              aria-label="Max parallel tasks"
              value={g.max_concurrent_tasks}
              onChange={v => advanced.update({ max_concurrent_tasks: v })}
              min={1}
              step={1}
            />
          )}
        </div>

        <NumberField
          label="Parallel workspace threads"
          help="Worktree threads that can run at once across all workspaces combined, not per workspace -- a 4th thread anywhere queues until one finishes. Local-mode threads always run one at a time per workspace, because they share its working directory. Max 20; each thread holds an agent session and a git worktree."
          value={g.max_parallel_threads ?? 3}
          onChange={v => advanced.update({ max_parallel_threads: v })}
          min={1}
          max={20}
          step={1}
        />

        <NumberField
          label="Parallel agent chats"
          help="Workspace agent chats that can be answering at once across all workspaces combined. A message beyond it waits (shown as queued) and starts when any chat finishes. Max 16; each running chat is a live agent session."
          value={g.max_parallel_chats ?? 4}
          onChange={v => advanced.update({ max_parallel_chats: v })}
          min={1}
          max={16}
          step={1}
        />

        <NumberField
          label="Per-task lock TTL (seconds)"
          help="How long task locks persist (prevents duplicate execution)."
          value={g.lock_ttl_seconds}
          onChange={v => advanced.update({ lock_ttl_seconds: v })}
          min={1}
          step={10}
        />

        <div className="space-y-1 pt-2 border-t border-line">
          {ADVANCED_FEATURE_TOGGLES.map(({ key, label, description }) => (
            <FeatureToggle
              key={key}
              label={label}
              description={description}
              enabled={!!g[key]}
              onToggle={() => advanced.update({ [key]: !g[key] })}
            />
          ))}
        </div>
      </SettingsBlock>
    </SettingsSection>
  );
}

export function EvaluationSection({ general }: { general: SlicedForm<SettingsConfig> }) {
  const g = general.form;
  const evaluation = general.slice(GENERAL_SLICES.evaluation);
  const [newKeyword, setNewKeyword] = useState('');
  const keywords = g.evaluation_skip_keywords || [];
  const addKeyword = () => {
    if (newKeyword.trim()) {
      evaluation.update({ evaluation_skip_keywords: [...keywords, newKeyword.trim()] });
      setNewKeyword('');
    }
  };

  return (
    <SettingsSection
      id="evaluation"
      title="Evaluation"
      actions={<SaveButton dirty={evaluation.dirty} isPending={evaluation.mutation.isPending} onClick={evaluation.save} />}
    >
      <SettingsBlock title="Evaluation by priority" setting="evaluationPriority">
        <div className="divide-y divide-line">
          <div className="flex items-center gap-2 py-2">
            <div className="flex-1">
              <div className="text-body font-semibold text-fg">High priority</div>
              <div className="text-xs text-fg-muted">Always evaluated (required)</div>
            </div>
            {/* A FIXED rule, so it is stated in words, not drawn as a toggle
                that toggles nothing (ui/AGENTS.md). */}
            <span className="text-xs font-medium text-fg-2">Always</span>
          </div>
          <div className="py-1">
            <FeatureToggle
              label="Medium priority"
              description="Evaluated when on (the same switch as Evaluate medium priority under Advanced)"
              enabled={!!g.enable_evaluation_medium_priority}
              onToggle={() => evaluation.update({ enable_evaluation_medium_priority: !g.enable_evaluation_medium_priority })}
            />
          </div>
          <div className="flex items-center gap-2 py-2">
            <div className="flex-1">
              <div className="text-body font-medium text-fg-muted">Low priority</div>
              <div className="text-xs text-fg-muted">Never evaluated</div>
            </div>
            <span className="text-xs font-medium text-fg-muted">Never</span>
          </div>
        </div>
      </SettingsBlock>

      <SettingsBlock
        title="Skip evaluation keywords"
        setting="skipKeywords"
        description="Tasks containing any of these keywords skip evaluation."
      >
        <div className="flex gap-2">
          <div className="flex-1 min-w-0">
            <Input
              id="settings-skip-keyword"
              type="text"
              aria-label="Skip evaluation keywords"
              value={newKeyword}
              onChange={e => setNewKeyword(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addKeyword();
                }
              }}
              placeholder="e.g., draft, test, demo"
            />
          </div>
          <Button icon={Plus} onClick={addKeyword}>Add</Button>
        </div>
        {keywords.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {keywords.map((keyword, i) => (
              <RemovableChip
                key={i}
                removeLabel={`Remove keyword ${keyword}`}
                onRemove={() => evaluation.update({ evaluation_skip_keywords: keywords.filter((_, idx) => idx !== i) })}
              >
                {keyword}
              </RemovableChip>
            ))}
          </div>
        )}
      </SettingsBlock>
    </SettingsSection>
  );
}
