import { useId, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { fetchAgents, fetchSkills } from '../../lib/api';
import type { LiveAssistConfig } from '../../lib/types';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useIsMobile } from '../../hooks/useIsMobile';
import BottomSheet from '../ui/BottomSheet';
import { DropdownMenu } from '../DropdownMenu';
import { CheckRow, RemovableChip } from '../settings/controls';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Select, Textarea } from '../ui/Field';
import { MENU_ROW } from '../ui/OverflowMenu';


interface PausedConfigEditorProps {
  config: LiveAssistConfig;
  onSave: (updates: { agentName?: string; agentDescription?: string; skills?: string[] }) => void;
  onClose: () => void;
}

export default function PausedConfigEditor({ config, onSave, onClose }: PausedConfigEditorProps) {
  const isCustom = config.agentName === 'custom';
  const [agentMode, setAgentMode] = useState<'existing' | 'custom'>(isCustom ? 'custom' : 'existing');
  const [selectedAgent, setSelectedAgent] = useState(isCustom ? '' : config.agentName);
  const [customDescription, setCustomDescription] = useState(isCustom ? config.agentDescription : '');
  const [selectedSkills, setSelectedSkills] = useState<string[]>([...(config.skills || [])]);
  const panelRef = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();
  const titleId = useId();
  const agentGroupId = useId();
  const skillsGroupId = useId();
  useFocusTrap(panelRef);

  const { data: agents } = useQuery({ queryKey: ['agents'], queryFn: fetchAgents });
  const { data: skills } = useQuery({ queryKey: ['skills'], queryFn: fetchSkills });

  const handleApply = () => {
    const updates: { agentName?: string; agentDescription?: string; skills?: string[] } = {};

    if (agentMode === 'custom') {
      if (config.agentName !== 'custom' || config.agentDescription !== customDescription) {
        updates.agentName = 'custom';
        updates.agentDescription = customDescription;
      }
    } else {
      if (config.agentName !== selectedAgent) {
        updates.agentName = selectedAgent;
      }
    }

    const currentSkills = config.skills || [];
    if (
      selectedSkills.length !== currentSkills.length ||
      selectedSkills.some((s, i) => s !== currentSkills[i])
    ) {
      updates.skills = selectedSkills;
    }

    onSave(updates);
  };

  const removeSkill = (skillName: string) => {
    setSelectedSkills((prev) => prev.filter((s) => s !== skillName));
  };

  const addSkill = (skillName: string) => {
    if (!selectedSkills.includes(skillName)) {
      setSelectedSkills((prev) => [...prev, skillName]);
    }
  };

  const availableSkills = skills?.filter((s) => !selectedSkills.includes(s.name)) ?? [];

  const content = (
    <>
      <div className="flex items-center justify-between">
        <h3 id={titleId} className="text-sm font-semibold text-fg">Edit session config</h3>
        <IconButton icon={X} label="Close" size="sm" onClick={onClose} />
      </div>

      {/* Agent selection */}
      <div role="group" aria-labelledby={agentGroupId} className="space-y-2">
        <div id={agentGroupId} className="text-body font-medium text-fg-2">Agent</div>
        <div className="flex flex-col sm:flex-row sm:gap-4">
          <CheckRow type="radio" name="editAgentMode" checked={agentMode === 'existing'} onChange={() => setAgentMode('existing')} className="text-body text-fg-2">
            Use existing agent
          </CheckRow>
          <CheckRow type="radio" name="editAgentMode" checked={agentMode === 'custom'} onChange={() => setAgentMode('custom')} className="text-body text-fg-2">
            Custom description
          </CheckRow>
        </div>

        {agentMode === 'existing' ? (
          <Select
            aria-label="Agent"
            value={selectedAgent}
            onChange={(e) => setSelectedAgent(e.target.value)}
          >
            <option value="">Select an agent...</option>
            {agents?.map((agent) => (
              <option key={agent.name} value={agent.name}>
                {agent.name} - {agent.role}
              </option>
            ))}
          </Select>
        ) : (
          <Textarea
            aria-label="Custom agent description"
            value={customDescription}
            onChange={(e) => setCustomDescription(e.target.value)}
            placeholder="Describe the agent's role and instructions..."
            rows={3}
            className="resize-none"
          />
        )}
      </div>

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

      {/* Buttons */}
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" onClick={handleApply}>
          Apply
        </Button>
      </div>
    </>
  );

  // A phone gets the same editor as a bottom sheet (calm redesign).
  if (isMobile) {
    return (
      <BottomSheet onClose={onClose} label="Edit session config">
        <div ref={panelRef} className="space-y-4 max-h-[75dvh] overflow-y-auto">
          {content}
        </div>
      </BottomSheet>
    );
  }

  return (
    <div className="fixed inset-0 bg-scrim flex items-center justify-center z-modal" onClick={onClose}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="rounded-xl border border-line bg-surface p-5 max-w-md w-full mx-4 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        {content}
      </div>
    </div>
  );
}
