import { Zap, Users, ListChecks, ClipboardCheck, Save, Lightbulb, ToggleLeft, ToggleRight } from 'lucide-react';
import type { ChatFactoryConfig } from '../../lib/types';
import { TOUCH_HIT } from './touch';
import { DropdownMenu } from '../DropdownMenu';

const DEFAULT_CONFIG: ChatFactoryConfig = {
  multiagent: false,
  planning: false,
  evaluation: false,
  checkpoints: false,
  skill_extraction: false,
  model_per_role: false,
};

const FEATURE_TOGGLES: { key: keyof ChatFactoryConfig; label: string; description: string; icon: typeof Users }[] = [
  { key: 'multiagent', label: 'Multi-Agent', description: 'Spawn specialist agents before main response', icon: Users },
  { key: 'planning', label: 'Planning', description: 'Plan complex prompts before executing', icon: ListChecks },
  { key: 'evaluation', label: 'Evaluation', description: 'Review response quality after completion', icon: ClipboardCheck },
  { key: 'checkpoints', label: 'Checkpoints', description: 'Save/resume interrupted pipeline', icon: Save },
  { key: 'skill_extraction', label: 'Skill Extract', description: 'Offer to save a repeatable procedure as a skill', icon: Lightbulb },
];

interface Props {
  config: ChatFactoryConfig | null;
  onConfigChange: (config: ChatFactoryConfig | null) => void;
  /** Drawn in the composer toolbar (calm redesign): a borderless picker that
   *  names its stage count inline and opens UPWARD, since the composer sits at
   *  the bottom of the panel. Absent: the header's icon button. */
  inComposer?: boolean;
}

export default function ChatFactoryMenu({ config, onConfigChange, inComposer = false }: Props) {
  const current = config || DEFAULT_CONFIG;
  const enabledCount = FEATURE_TOGGLES.filter(f => current[f.key]).length;

  const toggleFeature = (key: keyof ChatFactoryConfig) => {
    // Explicit state, never null: the server shows the merged config, and null would
    // snap back to a default that may be ON (Skill Extract). Reset is the way back.
    onConfigChange({ ...current, [key]: !current[key] });
  };

  const resetToDefaults = () => {
    onConfigChange(null);
  };

  // The shared menu primitive (CHAT-06): Escape closes it and gives the caret
  // back to the trigger, a second press on the trigger closes it, and it flips
  // above the trigger when below has no room (the composer sits at the bottom).
  // It used to be a hand-rolled popover that only an outside click closed.
  const trigger = inComposer ? (
    <button
      type="button"
      aria-haspopup="menu"
      aria-label={`Factory pipeline: ${enabledCount} ${enabledCount === 1 ? 'stage' : 'stages'} on`}
      title="Factory Pipeline"
      className={`${TOUCH_HIT} inline-flex items-center gap-1 h-8 px-2 rounded-md text-cap font-medium hover:bg-surface hover:text-fg transition-colors active:opacity-70 ${
        enabledCount > 0 ? 'text-fg' : 'text-fg-2'
      }`}
    >
      <Zap className={`w-3.5 h-3.5 ${enabledCount > 0 ? 'fill-current' : ''}`} />
      {enabledCount > 0 && <span className="font-mono tabular-nums">{enabledCount}</span>}
    </button>
  ) : (
    <button
      type="button"
      aria-haspopup="menu"
      aria-label={`Factory pipeline: ${enabledCount} ${enabledCount === 1 ? 'stage' : 'stages'} on`}
      className={`p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center transition-press duration-100 active:scale-[0.97] relative ${
        enabledCount > 0
          ? 'text-fg'
          : 'text-fg-2 hover:text-fg'
      }`}
      title="Factory Pipeline"
    >
      <Zap className={`w-4 h-4 ${enabledCount > 0 ? 'fill-current' : ''}`} />
      {enabledCount > 0 && (
        <span className="absolute -top-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-surface-2 border border-line-strong text-fg text-micro font-bold flex items-center justify-center">
          {enabledCount}
        </span>
      )}
    </button>
  );

  return (
    <DropdownMenu title="Factory pipeline" panelClassName="w-72" trigger={trigger}>
      {() => (
        <div className="-my-1">
          <div className="px-3 py-2 border-b border-line flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5 text-fg-muted" />
              <span className="text-body font-medium text-fg">Factory pipeline</span>
            </div>
            <button
              type="button"
              onClick={resetToDefaults}
              className={`${TOUCH_HIT} text-mini text-fg-muted hover:text-fg-2 transition-colors active:opacity-70`}
            >
              Reset
            </button>
          </div>

          <div className="p-2 space-y-0.5">
            {/* Switches keep the menu open: several are usually set in one visit. */}
            {FEATURE_TOGGLES.map(({ key, label, description, icon: Icon }) => (
              <button
                key={key}
                type="button"
                onClick={() => toggleFeature(key)}
                role="switch"
                aria-checked={!!current[key]}
                className="w-full flex items-center gap-2 px-2 py-1.5 coarse:min-h-11 rounded hover:bg-surface-2 transition-press duration-100 active:scale-[0.97] text-left"
              >
                <Icon className="w-3.5 h-3.5 text-fg-muted shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="text-cap font-medium text-fg-2">{label}</div>
                  <div className="text-micro text-fg-muted truncate">{description}</div>
                </div>
                {current[key] ? (
                  <ToggleRight className="w-5 h-5 text-ok shrink-0" />
                ) : (
                  <ToggleLeft className="w-5 h-5 text-fg-muted shrink-0" />
                )}
              </button>
            ))}
          </div>

          <div className="px-3 py-2 border-t border-line">
            <p className="text-micro text-fg-muted">
              Factory stages spawn extra AI sessions (additional cost). Per-session only -- resets on New Session.
            </p>
          </div>
        </div>
      )}
    </DropdownMenu>
  );
}
