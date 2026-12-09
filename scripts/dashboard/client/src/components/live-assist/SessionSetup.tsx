import { useState, useEffect, useId } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Play, ChevronDown, ChevronUp, MessageSquare, Zap, Mic, AudioWaveform, Hand, Wrench, X, Lightbulb, Plus } from 'lucide-react';
import { fetchAgents, fetchSkills } from '../../lib/api';
import { useSttSettings } from '../../hooks/useSttSettings';
import { useVoiceConfig } from '../../hooks/useVoiceConfig';
import type { LiveAssistConfig } from '../../lib/types';
import AgentEditorModal from '../AgentEditorModal';
import AgentPicker from './AgentPicker';
import ModelPicker from '../ModelPicker';
import { useModels } from '../../hooks/useModels';
import { DropdownMenu } from '../DropdownMenu';
import { CheckRow, RemovableChip } from '../settings/controls';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Icon } from '../ui/Icon';
import { Field, Input, Textarea } from '../ui/Field';
import { MENU_ROW } from '../ui/OverflowMenu';


interface SessionSetupProps {
  onStart: (config: LiveAssistConfig) => void;
  /** An agent named by the URL (`?agent=`, a chat card's "Open live assist"):
   *  preselected over the remembered and starred choices. */
  initialAgent?: string;
}

interface PersistedSetup {
  agentMode: 'existing' | 'custom';
  selectedAgent: string;
  customDescription: string;
  sessionMode: 'sliding' | 'fresh';
  sessionLabel: string;
  selectedSkills: string[];
}

const SETUP_STORAGE_KEY = 'live-assist-session-setup';
const DEFAULT_AGENT_KEY = 'live-assist-default-agent';
const ADVANCED_OPEN_KEY = 'live-assist-advanced-open';
const TIP_DISMISSED_KEY = 'live-assist-tip-dismissed';
const TIP_TEXT = 'Live Assist gives you a real-time AI assistant during meetings, presentations, or work sessions. It transcribes your voice, generates action cards, and helps you stay on track. Choose an agent role that matches your session context.';

const DEFAULT_SETUP: PersistedSetup = {
  agentMode: 'existing',
  selectedAgent: '',
  customDescription: '',
  sessionMode: 'sliding',
  sessionLabel: '',
  selectedSkills: [],
};

function loadSessionSetup(): PersistedSetup {
  try {
    const stored = localStorage.getItem(SETUP_STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored);
      return { ...DEFAULT_SETUP, ...parsed };
    }
  } catch { /* ignore */ }
  return { ...DEFAULT_SETUP };
}

function saveSessionSetup(setup: PersistedSetup): void {
  try {
    localStorage.setItem(SETUP_STORAGE_KEY, JSON.stringify(setup));
  } catch { /* ignore */ }
}

export default function SessionSetup({ onStart, initialAgent }: SessionSetupProps) {
  const [persisted] = useState(loadSessionSetup);
  const [agentMode, setAgentMode] = useState<'existing' | 'custom'>(initialAgent ? 'existing' : persisted.agentMode);
  const [selectedAgent, setSelectedAgent] = useState(initialAgent || persisted.selectedAgent);
  const [customDescription, setCustomDescription] = useState(persisted.customDescription);
  const [selectedSkills, setSelectedSkills] = useState<string[]>(persisted.selectedSkills);
  const [sessionMode, setSessionMode] = useState<'sliding' | 'fresh'>(persisted.sessionMode);
  const [sessionLabel, setSessionLabel] = useState(persisted.sessionLabel);
  const [showAgentEditor, setShowAgentEditor] = useState(false);
  const agentGroupId = useId();
  const skillsGroupId = useId();
  const modeGroupId = useId();
  const vadGroupId = useId();

  const { models } = useModels();
  const [selectedModel, setSelectedModel] = useState<string | null>(null);

  // STT settings -- VAD mode lives here; language/model live in the server
  // Voice config (/api/voice). Transcription is always server-stt.
  const [sttSettings, updateSttSettings] = useSttSettings();
  const voice = useVoiceConfig();

  // Default agent (starred)
  const [defaultAgent, setDefaultAgent] = useState(() => {
    try { return localStorage.getItem(DEFAULT_AGENT_KEY) || ''; } catch { return ''; }
  });

  // Tip banner
  const [tipDismissed, setTipDismissed] = useState(() => {
    try { return localStorage.getItem(TIP_DISMISSED_KEY) === '1'; } catch { return false; }
  });

  const dismissTip = () => {
    setTipDismissed(true);
    try { localStorage.setItem(TIP_DISMISSED_KEY, '1'); } catch { /* ignore */ }
  };

  // Advanced section toggle
  const [advancedOpen, setAdvancedOpen] = useState(() => {
    try { return localStorage.getItem(ADVANCED_OPEN_KEY) === '1'; } catch { return false; }
  });

  const toggleAdvanced = () => {
    const next = !advancedOpen;
    setAdvancedOpen(next);
    try { localStorage.setItem(ADVANCED_OPEN_KEY, next ? '1' : '0'); } catch { /* ignore */ }
  };

  // Persist setup preferences on change (excluding transcriptionModel and vadMode -- those live in sttSettings)
  useEffect(() => {
    saveSessionSetup({ agentMode, selectedAgent, customDescription, sessionMode, sessionLabel, selectedSkills });
  }, [agentMode, selectedAgent, customDescription, sessionMode, sessionLabel, selectedSkills]);

  const { data: agents } = useQuery({
    queryKey: ['agents'],
    queryFn: fetchAgents,
  });

  const { data: skills } = useQuery({
    queryKey: ['skills'],
    queryFn: fetchSkills,
  });

  // Auto-select agent: prefer starred default, then persisted, then first available
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!agents || agents.length === 0) return;
    const agentNames = agents.map((a) => a.name);
    if (defaultAgent && agentNames.includes(defaultAgent) && !selectedAgent) {
      setSelectedAgent(defaultAgent);
    } else if (!selectedAgent || !agentNames.includes(selectedAgent)) {
      setSelectedAgent(defaultAgent && agentNames.includes(defaultAgent) ? defaultAgent : agents[0].name);
    }
  }, [agents, defaultAgent, selectedAgent]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const canStart =
    agentMode === 'existing' ? selectedAgent !== '' : customDescription.trim() !== '';
  // The auto-select above replaces an unknown agent, so a requested one that is
  // missing must be SAID, or the session would start with a different agent.
  const requestedAgentMissing = !!initialAgent && !!agents && !agents.some((a) => a.name === initialAgent);

  const handleStart = () => {
    if (!canStart) return;
    onStart({
      agentName: agentMode === 'existing' ? selectedAgent : 'custom',
      agentDescription: agentMode === 'custom' ? customDescription : '',
      skills: selectedSkills,
      sessionMode,
      transcriptionModel: 'server-stt',
      sessionLabel: sessionLabel.trim() || undefined,
      vadMode: sttSettings.vadMode,
      model: selectedModel || undefined,
    });
  };

  const removeSkill = (skillName: string) => {
    setSelectedSkills((prev) => prev.filter((s) => s !== skillName));
  };

  const addSkill = (skillName: string) => {
    if (!selectedSkills.includes(skillName)) {
      setSelectedSkills((prev) => [...prev, skillName]);
    }
  };

  const toggleDefaultAgent = () => {
    const next = selectedAgent === defaultAgent ? '' : selectedAgent;
    setDefaultAgent(next);
    try { localStorage.setItem(DEFAULT_AGENT_KEY, next); } catch { /* ignore */ }
  };

  const summary = [
    { key: 'mode', icon: sessionMode === 'sliding' ? MessageSquare : Zap, text: sessionMode === 'sliding' ? 'Sliding' : 'Fresh' },
    { key: 'lang', icon: Mic, text: voice.language },
    { key: 'vad', icon: sttSettings.vadMode === 'auto' ? AudioWaveform : Hand, text: sttSettings.vadMode === 'auto' ? 'Auto VAD' : 'Push-to-talk' },
    { key: 'skills', icon: Wrench, text: `${selectedSkills.length} skill${selectedSkills.length !== 1 ? 's' : ''}` },
  ];
  const availableSkills = skills?.filter((s) => !selectedSkills.includes(s.name)) ?? [];

  return (
    <div className="rounded-xl border border-line bg-surface p-3 sm:p-5 space-y-4 max-w-2xl w-full mx-auto overflow-x-clip">
      <h2 className="text-body font-semibold text-fg">Session setup</h2>
      <p className="text-fg-2 text-sm">
        Start a real-time assisted session with voice transcription and AI agent support.
      </p>

      {/* Tip banner: whole on desktop, one line that opens on a phone so the
          Start button stays on the first screen (LIBB-06). */}
      {!tipDismissed && (
        <div className="flex items-start gap-2 pl-2 sm:pl-3 pr-1 py-1 rounded-md bg-surface-2 text-fg-2 text-body">
          <Icon icon={Lightbulb} size="sm" className="text-fg-muted mt-1.5 max-lg:hidden" />
          <div className="flex-1 py-1 max-lg:hidden">
            <span className="font-medium text-fg">Tip:</span> {TIP_TEXT}
          </div>
          <details className="flex-1 min-w-0 lg:hidden">
            <summary className="flex items-center gap-2 min-h-11 cursor-pointer list-none">
              <Icon icon={Lightbulb} size="sm" className="text-fg-muted" />
              <span><span className="font-medium text-fg">Tip:</span> what Live Assist does</span>
            </summary>
            <p className="pb-2">{TIP_TEXT}</p>
          </details>
          <IconButton icon={X} label="Dismiss tip" size="sm" onClick={dismissTip} />
        </div>
      )}

      {/* Session label */}
      <Field label="Session label (optional)">
        <Input
          type="text"
          value={sessionLabel}
          onChange={(e) => setSessionLabel(e.target.value)}
          placeholder="e.g. Sprint Planning, Client Call..."
        />
      </Field>

      {/* Agent selection */}
      <div role="group" aria-labelledby={agentGroupId} className="space-y-2">
        <div id={agentGroupId} className="text-body font-medium text-fg-2">Agent</div>
        <div className="flex flex-col sm:flex-row sm:gap-4">
          <CheckRow type="radio" name="agentMode" checked={agentMode === 'existing'} onChange={() => setAgentMode('existing')} className="text-body text-fg-2">
            Use existing agent
          </CheckRow>
          <CheckRow type="radio" name="agentMode" checked={agentMode === 'custom'} onChange={() => setAgentMode('custom')} className="text-body text-fg-2">
            Custom description
          </CheckRow>
        </div>

        {requestedAgentMissing && (
          <div className="text-xs text-warn" data-testid="requested-agent-missing">
            The chat asked for agent "{initialAgent}", which is not in the agent list.
          </div>
        )}
        {agentMode === 'existing' ? (
          <AgentPicker
            agents={agents || []}
            selectedAgent={selectedAgent}
            onSelect={setSelectedAgent}
            defaultAgent={defaultAgent}
            onToggleDefault={toggleDefaultAgent}
            onEdit={selectedAgent ? () => setShowAgentEditor(true) : undefined}
          />
        ) : (
          <Textarea
            value={customDescription}
            onChange={(e) => setCustomDescription(e.target.value)}
            placeholder="Describe the agent's role and instructions..."
            aria-label="Custom agent description"
            rows={3}
            className="resize-none"
          />
        )}
      </div>

      {/* Model picker */}
      <div>
        <label className="text-body font-medium text-fg-2 mb-1 block">Model</label>
        <ModelPicker
          value={selectedModel}
          onChange={setSelectedModel}
          models={models}
          placeholder="Use global default"
        />
      </div>

      {/* Advanced toggle. Collapsed, it carries the summary of what is inside:
          the four summary chips used to be separate 22px buttons that each did
          exactly what this toggle does. */}
      <button
        type="button"
        onClick={toggleAdvanced}
        aria-expanded={advancedOpen}
        className="relative before:absolute before:content-[''] before:-inset-px w-full flex items-center gap-2 min-h-8 coarse:min-h-11 px-2.5 py-1 rounded-md border border-line bg-surface text-xs text-fg-2 text-left hover:bg-surface-2 transition-press active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <span className="font-medium">Advanced</span>
        {!advancedOpen && (
          <span className="flex-1 min-w-0 flex flex-wrap gap-x-3 gap-y-0.5 text-fg-muted">
            {summary.map(({ key, icon, text }) => (
              <span key={key} className="inline-flex items-center gap-1 text-mini">
                <Icon icon={icon} size="xs" />
                {text}
              </span>
            ))}
          </span>
        )}
        <Icon icon={advancedOpen ? ChevronUp : ChevronDown} size="sm" className="ml-auto" />
      </button>

      {/* Advanced options (collapsible) */}
      {advancedOpen && (
        <div className="space-y-4">
          {/* Skills */}
          <div role="group" aria-labelledby={skillsGroupId} className="space-y-2">
            <div id={skillsGroupId} className="text-body font-medium text-fg-2">Skills</div>
            <div className="flex flex-wrap items-center gap-2">
              {selectedSkills.map((skill) => (
                <RemovableChip key={skill} mono={false} removeLabel={`Remove skill ${skill}`} onRemove={() => removeSkill(skill)}>
                  {skill}
                </RemovableChip>
              ))}
              <DropdownMenu
                title="Skills to add"
                panelClassName="w-56 max-w-[calc(100vw-3rem)]"
                trigger={<Button size="sm" icon={Plus}>Add skill</Button>}
              >
                {(close) => (
                  <div className="max-h-64 overflow-y-auto">
                    {availableSkills.map((skill) => (
                      <button
                        key={skill.name}
                        type="button"
                        role="menuitem"
                        onClick={() => { addSkill(skill.name); close(); }}
                        className={`${MENU_ROW} text-fg`}
                      >
                        <span className="truncate">{skill.name}</span>
                      </button>
                    ))}
                    {availableSkills.length === 0 && (
                      <div className="px-3 py-2 text-xs text-fg-muted">
                        No more skills available
                      </div>
                    )}
                  </div>
                )}
              </DropdownMenu>
            </div>
          </div>

          {/* Session mode */}
          <div role="group" aria-labelledby={modeGroupId} className="space-y-1">
            <div id={modeGroupId} className="text-body font-medium text-fg-2">Session mode</div>
            <CheckRow type="radio" name="sessionMode" checked={sessionMode === 'sliding'} onChange={() => setSessionMode('sliding')}>
              <span className="block text-xs text-fg">Sliding context (recommended)</span>
              <span className="block text-mini text-fg-muted break-words">
                Agent maintains full conversation history -- understands references to earlier
                discussion. Best for meetings, interviews, and conversations. Higher token usage.
              </span>
            </CheckRow>
            <CheckRow type="radio" name="sessionMode" checked={sessionMode === 'fresh'} onChange={() => setSessionMode('fresh')}>
              <span className="block text-xs text-fg">Fresh per chunk</span>
              <span className="block text-mini text-fg-muted break-words">
                Each voice segment processed independently with a brief summary of prior context.
                Best for dictation, note-taking, or very long sessions where token limits matter.
              </span>
            </CheckRow>
          </div>

          {/* Speech detection mode */}
          <div role="group" aria-labelledby={vadGroupId} className="space-y-1">
            <div id={vadGroupId} className="text-body font-medium text-fg-2">Speech detection</div>
            <CheckRow type="radio" name="vadMode" checked={sttSettings.vadMode === 'auto'} onChange={() => updateSttSettings({ vadMode: 'auto' })}>
              <span className="block text-xs text-fg">Auto VAD (recommended)</span>
              <span className="block text-mini text-fg-muted">
                Automatically detects speech boundaries and transcribes each phrase
              </span>
            </CheckRow>
            <CheckRow type="radio" name="vadMode" checked={sttSettings.vadMode === 'push-to-talk'} onChange={() => updateSttSettings({ vadMode: 'push-to-talk' })}>
              <span className="block text-xs text-fg">Push-to-talk</span>
              <span className="block text-mini text-fg-muted">
                Records from start to stop, then transcribes the entire recording at once
              </span>
            </CheckRow>
          </div>
        </div>
      )}

      {/* Start button: pinned above the tab bar below lg, so the page's main
          action is on the first screen and the keyboard does not hide it. */}
      <div className="max-lg:sticky max-lg:bottom-[calc(var(--tabbar-height)+env(safe-area-inset-bottom))] max-lg:z-sticky pt-3 pb-1 bg-surface lg:bg-transparent">
        <Button variant="primary" size="lg" icon={Play} fullWidth onClick={handleStart} disabled={!canStart}>
          Start Live Assist
        </Button>
      </div>

      {/* Agent editor modal */}
      {showAgentEditor && selectedAgent && (
        <AgentEditorModal
          isOpen={showAgentEditor}
          agentName={selectedAgent}
          onClose={() => setShowAgentEditor(false)}
        />
      )}
    </div>
  );
}
