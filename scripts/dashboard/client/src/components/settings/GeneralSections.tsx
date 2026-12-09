/**
 * Settings > General, first half: Appearance, Models and reasoning, Context and
 * memory (Sidebar is SidebarSection.tsx). The forms are owned by the page
 * (useSettingsPageForms.ts); these components only draw them.
 */
import { useRef } from 'react';
import { RefreshCw } from 'lucide-react';
import ThemePicker from '../ThemePicker';
import ChatActivitySaveCard from '../ChatActivitySaveCard';
import { MemorySyncSection } from '../MemorySyncControl';
import ModelPicker from '../ModelPicker';
import ClaudeCodeModelInput from '../ClaudeCodeModelInput';
import { useModels } from '../../hooks/useModels';
import { useFastMode } from '../../hooks/useFastMode';
import { ToggleButton } from '../ui/ToggleButton';
import { SaveButton } from '../ui/SaveButton';
import { Button } from '../ui/Button';
import { Input, Select } from '../ui/Field';
import { NumberField, RemovableChip } from './controls';
import { LABEL, SettingsBlock, SettingsSection } from './SettingsBlock';
import { GENERAL_SLICES, INSIGHTS_KEYS } from './formSlices';
import type { SelfEvolutionForm, SettingsPageForms, SlicedForm } from './useSettingsPageForms';
import type { SettingsConfig } from '../../lib/types';

export function AppearanceSection() {
  return (
    <SettingsSection id="appearance" title="Appearance">
      <SettingsBlock
        setting="theme"
        description="Applies instantly and is remembered on this device. The light/dark switch flips between your last-used light and dark themes."
      >
        <ThemePicker />
      </SettingsBlock>
    </SettingsSection>
  );
}

export function ModelsSection({ general, thinking }: {
  general: SlicedForm<SettingsConfig>;
  thinking: SettingsPageForms['thinking'];
}) {
  const { models, refresh, isRefreshing, lastRefresh, refreshError } = useModels();
  const fast = useFastMode();
  const g = general.form;
  // Single-control blocks save as they change (SET-09); Compaction has several
  // fields and keeps its own Save. Each Save commits only its block's fields.
  const defaultModel = general.slice(GENERAL_SLICES.defaultModel, 'Default model saved.');
  const claudeCode = general.slice(GENERAL_SLICES.claudeCodeModel, 'Claude Code default saved.');
  const chatHarness = general.slice(GENERAL_SLICES.chatHarness, 'Default harness saved.');
  const compaction = general.slice(GENERAL_SLICES.compaction);
  // A preset pill saves at once; the Custom text box changes on every
  // keystroke, so a typed model waits for its Save. The flag is set by the
  // text box's own change event, which reaches this wrapper first (capture).
  const typingCustom = useRef(false);
  const compactionOn = g.compaction_enabled ?? true;

  return (
    <SettingsSection id="models" title="Models and reasoning">
      <SettingsBlock
        title="Default model"
        setting="defaultModel"
        description="Fallback for every agent session. Per-task or per-surface picks take priority. Leave blank to use the Pi SDK default. Saves as you pick."
      >
        <ModelPicker
          value={g.default_model ?? null}
          onChange={spec => defaultModel.commit({ default_model: spec })}
          models={models}
          placeholder="Pi SDK default"
        />
        {/* The server builds its model registry ONCE at boot. A provider that
            discovers its models over the network (the OCBridge hub) registers
            nothing when that service is not yet listening, so a dashboard that
            started first shows an empty provider until something rebuilds it.
            This is that control -- explicit, because the rebuild re-scans every
            skill and extension and costs about a second of server time. */}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            icon={RefreshCw}
            loading={isRefreshing}
            onClick={refresh}
            title="Rebuild the server's model registry -- picks up providers that came up after the dashboard started"
          >
            {isRefreshing ? 'Rebuilding...' : 'Refresh model list'}
          </Button>
          <span className="text-xs text-fg-muted">
            {refreshError
              ? `Refresh failed: ${refreshError.message}`
              : lastRefresh
                ? `${lastRefresh.available} available of ${lastRefresh.all} known`
                : `${models.length} models loaded`}
          </span>
        </div>
      </SettingsBlock>

      <SettingsBlock
        title="Claude Code default"
        setting="claudeCodeModel"
        description="Used by Ralph loops on the Claude Code CLI that leave the model blank. No effect on Pi SDK or generic loops. A preset saves when picked; a custom model saves with its Save."
        actions={claudeCode.dirty && (
          <SaveButton dirty isPending={claudeCode.mutation.isPending} onClick={claudeCode.save} />
        )}
      >
        <div onChangeCapture={() => { typingCustom.current = true; }}>
          <ClaudeCodeModelInput
            value={g.claude_code_default_model ?? null}
            onChange={spec => {
              const typed = typingCustom.current;
              typingCustom.current = false;
              if (typed) claudeCode.update({ claude_code_default_model: spec });
              else claudeCode.commit({ claude_code_default_model: spec });
            }}
          />
        </div>
      </SettingsBlock>

      <SettingsBlock
        title="Default harness for new chats"
        setting="chatHarness"
        description="The harness a new chat starts on when nothing names one. Picking a harness inside a chat changes only that chat. Saves as you pick."
        actions={
          <div className="w-48">
            <Select
              aria-label="Default harness for new chats"
              value={g.chat_backend ?? 'pi'}
              onChange={e => chatHarness.commit({ chat_backend: e.target.value as 'pi' | 'claude-code' })}
            >
              <option value="pi">Pi</option>
              <option value="claude-code">Claude Code</option>
            </Select>
          </div>
        }
      />

      <SettingsBlock
        title="Thinking level"
        setting="thinkingLevel"
        description="How much reasoning thinking models produce. Higher levels add quality, latency and token cost. Saves immediately; new sessions inherit it."
        actions={
          <div className="w-48">
            <Select
              aria-label="Thinking level"
              value={thinking.level}
              onChange={e => thinking.set(e.target.value)}
              disabled={thinking.isPending}
            >
              {thinking.available.map(lvl => (
                <option key={lvl} value={lvl}>{lvl === 'unlimited' ? 'Unlimited (Model Default)' : lvl.charAt(0).toUpperCase() + lvl.slice(1)}</option>
              ))}
            </Select>
          </div>
        }
      />

      <SettingsBlock
        title="Fast mode"
        setting="fastMode"
        description="App-wide: agents treat you as in a hurry -- they answer as soon as they have what they need, with no visual blocks and no extra steps, across chat, tasks, live assist and channels. They still never guess a fact. Same switch as the status panel; a chat can override it from its Fast button. Saves immediately."
        actions={
          <ToggleButton label="Fast mode" enabled={fast.enabled} onChange={fast.toggle} labels={{ on: 'On', off: 'Off' }} />
        }
      />

      <SettingsBlock
        title="Context compaction"
        setting="compaction"
        description="When context use reaches this share of the model's window, older messages are summarized to free space."
        actions={<>
          <ToggleButton
            label="Context compaction"
            enabled={compactionOn}
            onChange={() => compaction.update({ compaction_enabled: !compactionOn })}
            labels={{ on: 'Enabled', off: 'Disabled' }}
          />
          <SaveButton dirty={compaction.dirty} isPending={compaction.mutation.isPending} onClick={compaction.save} />
        </>}
      >
        <div className="space-y-1.5">
          <label htmlFor="settings-compaction-pct" className={LABEL}>Compact at % of context window</label>
          <div className="flex items-center gap-3">
            <input
              id="settings-compaction-pct"
              type="range"
              min={50}
              max={99}
              value={g.compaction_threshold_pct ?? 85}
              onChange={e => compaction.update({ compaction_threshold_pct: parseInt(e.target.value, 10) })}
              disabled={!compactionOn}
              className="flex-1 min-w-0 h-6 coarse:h-11 accent-accent disabled:opacity-40"
            />
            <NumberField
              aria-label="Compact at % of context window (number)"
              min={50}
              max={99}
              value={g.compaction_threshold_pct ?? 85}
              onChange={v => compaction.update({ compaction_threshold_pct: v })}
              disabled={!compactionOn}
              widthClass="w-16 shrink-0 coarse:w-20"
              className="text-center"
            />
            <span className="text-sm text-fg-2">%</span>
          </div>
        </div>
        <NumberField
          label="Keep recent tokens after compaction"
          help="Recent tokens preserved when compaction runs."
          min={1000}
          value={g.compaction_keep_recent_tokens ?? 20000}
          onChange={v => compaction.update({ compaction_keep_recent_tokens: v })}
          disabled={!compactionOn}
        />
      </SettingsBlock>
    </SettingsSection>
  );
}

const PROFILE_DEFAULTS = { full: { files: ['MEMORY/SOUL.md', 'MEMORY/core.md', 'MEMORY/APP-MAP.md'] }, light: { files: ['MEMORY/SOUL.md'] }, none: { files: [] } };
const SESSION_DEFAULTS = { task: 'full', task_self: 'light', chat: 'full', live_assist: 'none', council: 'none', ralph: 'none', subagent: 'light' };
const SESSION_TYPES = [
  { key: 'task', label: 'Task (regular)' },
  { key: 'task_self', label: 'Task (SELF)' },
  { key: 'chat', label: 'Chat' },
  { key: 'live_assist', label: 'Live Assist' },
  { key: 'council', label: 'Council' },
  { key: 'ralph', label: 'Ralph' },
  { key: 'subagent', label: 'Subagent' },
] as const;

export function ContextSection({ general, selfEvolution }: {
  general: SlicedForm<SettingsConfig>;
  selfEvolution: SlicedForm<SelfEvolutionForm>;
}) {
  const g = general.form;
  const profilesForm = general.slice(GENERAL_SLICES.contextProfiles);
  const insights = selfEvolution.slice(INSIGHTS_KEYS, 'Insights per prompt saved.');
  const profiles = g.context_profiles ?? PROFILE_DEFAULTS;
  const defaults = g.context_defaults ?? SESSION_DEFAULTS;
  return (
    <SettingsSection id="context" title="Context and memory">
      <ChatActivitySaveCard />

      {/* insight_injection_max_results had no control until 2026-10-27. It is a
          key of the self_evolution OBJECT, which the server replaces whole, so
          it is a slice of the Self-evolution form: its Save sends the last
          saved object with this one field laid over it (useSettingsForm
          'replace'), so it neither wipes nor commits the section's fields. */}
      <SettingsBlock
        title="Insights per prompt"
        setting="insightsPerPrompt"
        description="How many learned insights ride along with each prompt when self-evolution injects them."
        actions={<SaveButton dirty={insights.dirty} isPending={insights.mutation.isPending} onClick={insights.save} />}
      >
        <NumberField
          aria-label="Insights per prompt"
          min={1}
          max={50}
          value={insights.form.insight_injection_max_results}
          onChange={v => insights.update({ insight_injection_max_results: v })}
          widthClass="w-24"
        />
      </SettingsBlock>

      <SettingsBlock
        title="Context profiles"
        setting="contextProfiles"
        description="Which memory files are injected into each session type. Profiles list the files; the defaults map session types to profiles."
        actions={<SaveButton dirty={profilesForm.dirty} isPending={profilesForm.mutation.isPending} onClick={profilesForm.save} />}
      >
        {(['full', 'light', 'none'] as const).map(profileName => {
          const profile = profiles[profileName] ?? { files: [] };
          return (
            <div key={profileName} className="space-y-1.5">
              <div className={`${LABEL} capitalize`}>{profileName} profile</div>
              <div className="flex flex-wrap items-center gap-1.5">
                {(profile.files || []).map((f: string, i: number) => (
                  profileName !== 'none' ? (
                    <RemovableChip
                      key={i}
                      removeLabel={`Remove ${f} from the ${profileName} profile`}
                      onRemove={() => {
                        const updated = { ...profiles };
                        updated[profileName] = { files: profile.files.filter((_: string, j: number) => j !== i) };
                        profilesForm.update({ context_profiles: updated });
                      }}
                    >
                      {f}
                    </RemovableChip>
                  ) : (
                    <span key={i} className="inline-flex items-center px-2 py-1 rounded-md bg-surface-2 border border-line text-xs font-mono text-fg-2">{f}</span>
                  )
                ))}
                {profileName !== 'none' && (
                  <div className="w-48 max-w-full">
                    <Input
                      type="text"
                      aria-label={`Add a file to the ${profileName} profile`}
                      placeholder="Add file path..."
                      className="font-mono"
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          const val = (e.target as HTMLInputElement).value.trim();
                          if (val) {
                            const updated = { ...profiles };
                            updated[profileName] = { files: [...profile.files, val] };
                            profilesForm.update({ context_profiles: updated });
                            (e.target as HTMLInputElement).value = '';
                          }
                        }
                      }}
                    />
                  </div>
                )}
              </div>
            </div>
          );
        })}

        <div className="border-t border-line pt-3">
          <div className={`${LABEL} mb-2`}>Default profile per session type</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2">
            {SESSION_TYPES.map(({ key, label }) => (
              <div key={key} className="flex items-center justify-between gap-2">
                <span className="text-body text-fg-2">{label}</span>
                <div className="w-24 shrink-0">
                  <Select
                    // The session type is rendered as a bare <span>, so without this
                    // these seven selects have NO accessible name: a screen reader
                    // announces seven identical "combo box, Full" controls.
                    aria-label={`Default context profile for ${label}`}
                    value={defaults[key] ?? 'full'}
                    onChange={e => profilesForm.update({ context_defaults: { ...defaults, [key]: e.target.value } })}
                  >
                    <option value="full">Full</option>
                    <option value="light">Light</option>
                    <option value="none">None</option>
                  </Select>
                </div>
              </div>
            ))}
          </div>
        </div>
      </SettingsBlock>

      <MemorySyncSection />
    </SettingsSection>
  );
}
