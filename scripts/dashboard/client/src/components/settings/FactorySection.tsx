/**
 * Settings > Task factory (Pipeline and roles). Every control here is a key of
 * the general settings form; each block draws its own slice of it and its Save
 * sends only that slice's fields (formSlices.ts).
 */
import ModelPicker from '../ModelPicker';
import { useModels } from '../../hooks/useModels';
import { ToggleButton } from '../ui/ToggleButton';
import { FeatureToggle } from '../ui/FeatureToggle';
import { SaveButton } from '../ui/SaveButton';
import { SettingsBlock, SettingsSection } from './SettingsBlock';
import type { SlicedForm } from './useSettingsPageForms';
import { FACTORY_ROLES, PIPELINE_STAGES } from './factoryStages';
import { GENERAL_SLICES } from './formSlices';
import type { SettingsConfig } from '../../lib/types';

export default function FactorySection({ general }: { general: SlicedForm<SettingsConfig> }) {
  const { models } = useModels();
  const g = general.form;
  const pipeline = general.slice(GENERAL_SLICES.corePipeline);
  const roles = general.slice(GENERAL_SLICES.modelPerRole);
  const intelligence = general.slice(GENERAL_SLICES.intelligence);
  const perRole = g.factory_enable_model_per_role ?? false;

  return (
    <SettingsSection
      id="factory"
      title="Pipeline and roles"
      description="These defaults also apply to chat sessions. A chat can override them from the Zap button in the chat panel."
    >
      <SettingsBlock
        title="Core pipeline"
        setting="corePipeline"
        actions={<SaveButton dirty={pipeline.dirty} isPending={pipeline.mutation.isPending} onClick={pipeline.save} />}
      >
        <div className="space-y-1">
          {PIPELINE_STAGES.map(({ key, label, description, fallback }) => (
            <FeatureToggle
              key={key}
              label={label}
              description={description}
              enabled={g[key] ?? fallback}
              onToggle={() => pipeline.update({ [key]: !(g[key] ?? fallback) })}
            />
          ))}
        </div>
      </SettingsBlock>

      <SettingsBlock
        title="Model per role"
        setting="modelPerRole"
        description="Separate models for the orchestrator, worker and validator roles."
        actions={<>
          <ToggleButton
            label="Model per role"
            enabled={perRole}
            onChange={() => roles.update({ factory_enable_model_per_role: !perRole })}
            labels={{ on: 'Enabled', off: 'Disabled' }}
          />
          <SaveButton dirty={roles.dirty} isPending={roles.mutation.isPending} onClick={roles.save} />
        </>}
      >
        {perRole && FACTORY_ROLES.map(({ key, label }) => (
          <div key={key} className="space-y-1.5">
            <div className="block text-body font-medium text-fg-2">{label}</div>
            <ModelPicker
              models={models}
              value={g[key] ?? null}
              onChange={spec => roles.update({ [key]: spec })}
              placeholder="Use default model"
            />
          </div>
        ))}
      </SettingsBlock>

      <SettingsBlock
        title="Intelligence"
        setting="intelligence"
        actions={<SaveButton dirty={intelligence.dirty} isPending={intelligence.mutation.isPending} onClick={intelligence.save} />}
      >
        <div className="space-y-1">
          <FeatureToggle
            label="Skill learning"
            description="Chat: after a long multi-step job, offer once (one line) to save it as a skill"
            enabled={g.factory_enable_skill_extraction ?? true}
            onToggle={() => intelligence.update({ factory_enable_skill_extraction: !(g.factory_enable_skill_extraction ?? true) })}
          />
          <FeatureToggle
            label="Mission progress UI"
            description="Show milestone/step progress in task detail page"
            enabled={g.factory_enable_progress_ui ?? true}
            onToggle={() => intelligence.update({ factory_enable_progress_ui: !(g.factory_enable_progress_ui ?? true) })}
          />
        </div>
      </SettingsBlock>
    </SettingsSection>
  );
}
