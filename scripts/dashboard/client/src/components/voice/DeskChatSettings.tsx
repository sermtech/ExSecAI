import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getDeskDictationStatus, updateVoiceConfig,
  type DeskChatConversation, type DeskOutput, type DeskStopMode, type VoiceConfig, type VoiceDeskSettings,
} from '../../lib/api/voice';
import { fetchWorkspaces } from '../../lib/api/workspaces';
import { CheckboxField, Field, Hint, SectionHeading } from './settingsControls';
import ChordPicker from './ChordPicker';
import { Select } from '../ui/Field';
import { OUTPUT_LABELS, STOP_LABELS } from './deskLabels';

/**
 * Desk chat: hold a hotkey in any Windows app, speak, release, and the words go
 * to an agent as a turn (docs/plans/2026-10-21-desk-chat-hotkey.md). The reply
 * is spoken only as the chat's own speech settings say.
 *
 * Saves go straight to PUT /api/voice section `desk`, like DeskDictationSettings,
 * because the server can refuse a chord or a target with a reason that belongs
 * beside the control.
 */

const CONVERSATION_OPTIONS: { value: DeskChatConversation; label: string }[] = [
  { value: 'continue', label: 'Continue the same chat' },
  { value: 'new', label: 'Start a new chat each time' },
];

export interface DeskChatSettingsProps {
  desk: VoiceDeskSettings;
  isOpen: boolean;
}

export default function DeskChatSettings({ desk, isOpen }: DeskChatSettingsProps) {
  const qc = useQueryClient();
  const [saveError, setSaveError] = useState<string | null>(null);

  // The bindable keys: the SAME query (and cache entry) desk dictation reads.
  const { data: info } = useQuery({
    queryKey: ['desk-dictation'],
    queryFn: getDeskDictationStatus,
    enabled: isOpen,
  });
  const keys = info?.keys ?? [];
  const stopModes = info?.stopModes ?? [];
  const outputs = info?.outputs ?? [];

  const { data: workspaces } = useQuery({
    queryKey: ['workspaces'],
    queryFn: fetchWorkspaces,
    enabled: isOpen,
    staleTime: 5000,
  });

  const save = useMutation({
    mutationFn: (patch: Partial<VoiceDeskSettings>) => updateVoiceConfig({ desk: patch }),
    onSuccess: (data: VoiceConfig) => {
      qc.setQueryData(['voice'], data);
      void qc.invalidateQueries({ queryKey: ['desk-dictation'] });
    },
  });

  const submit = (patch: Partial<VoiceDeskSettings>) => {
    setSaveError(null);
    save.mutate(patch, {
      onError: (err) => setSaveError((err as Error).message || 'Save failed'),
    });
  };

  const projects = workspaces ?? [];
  // A stored project that no longer exists still shows, so the select never
  // silently reads as some other agent.
  const storedId = desk.chatTarget.startsWith('workspace:') ? desk.chatTarget.slice('workspace:'.length) : null;
  const missing = storedId && workspaces && !projects.some((w) => w.id === storedId) ? storedId : null;

  // A wrapper, not a fragment: the labels sat on the control above (SET-17).
  return (
    <div className="space-y-3">
      <SectionHeading>Desk chat (hold to talk to an agent)</SectionHeading>
      <Hint>
        Hold the hotkey in any Windows app on this PC, speak, and release: your words go to the
        agent below.
      </Hint>

      <CheckboxField label="Enable desk chat" checked={desk.chatEnabled} onChange={(v) => submit({ chatEnabled: v })} />

      <Field label="Hotkey">
        <ChordPicker
          value={desk.chatHotkey}
          keys={keys}
          keyLabel="Chat hotkey key"
          onChange={(chatHotkey) => { if (chatHotkey !== desk.chatHotkey) submit({ chatHotkey }); }}
        />
      </Field>

      <Field label="Chat hotkey stops">
        <Select
          aria-label="Chat stop"
          value={desk.chatStop}
          onChange={(e) => submit({ chatStop: e.target.value as DeskStopMode })}
        >
          {stopModes.map((m) => <option key={m} value={m}>{STOP_LABELS[m]}</option>)}
        </Select>
      </Field>

      <Field label="Chat text goes to">
        <Select
          aria-label="Chat output"
          value={desk.chatOutput}
          onChange={(e) => submit({ chatOutput: e.target.value as DeskOutput })}
        >
          {outputs.map((o) => <option key={o} value={o}>{OUTPUT_LABELS[o]}</option>)}
        </Select>
      </Field>

      <Field label="Agent">
        <Select
          aria-label="Desk chat agent"
          value={desk.chatTarget}
          onChange={(e) => submit({ chatTarget: e.target.value })}
        >
          <option value="general">General chat</option>
          {projects.map((w) => (
            <option key={w.id} value={`workspace:${w.id}`}>{w.name}</option>
          ))}
          {missing && <option value={desk.chatTarget}>{`Missing project (${missing})`}</option>}
        </Select>
      </Field>

      <Field label="Conversation">
        <Select
          aria-label="Desk chat conversation"
          value={desk.chatConversation}
          onChange={(e) => submit({ chatConversation: e.target.value as DeskChatConversation })}
        >
          {CONVERSATION_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </Select>
      </Field>

      {saveError && <Hint bad>{saveError}</Hint>}
      <Hint>
        The agent and conversation apply to any desk key set to Send to the agent. The reply is
        read aloud on this PC when speech output is on and Speak desk replies on this PC is on.
      </Hint>
    </div>
  );
}
