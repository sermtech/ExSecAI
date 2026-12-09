import { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X, Save } from 'lucide-react';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { Field, Input, Select, Textarea } from './ui/Field';
import WorkspaceAccessSelect, { type WorkspaceAccessValue } from './WorkspaceAccessSelect';
import type { Prompt } from '../lib/types';
import { SCHEDULE_PRESETS } from '../lib/schedule-presets';

interface PromptEditorModalProps {
  isOpen: boolean;
  prompt: Prompt | null;
  folders: string[];
  onSave: (data: { title: string; text: string; folder: string; tags: string[]; schedule?: string; workspace: string; access?: 'read-only' | 'full' }) => void;
  onClose: () => void;
}

export default function PromptEditorModal({ isOpen, prompt, folders, onSave, onClose }: PromptEditorModalProps) {
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [folder, setFolder] = useState('General');
  const [newFolder, setNewFolder] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [scheduleSelect, setScheduleSelect] = useState('');
  const [customSchedule, setCustomSchedule] = useState('');
  const [project, setProject] = useState<WorkspaceAccessValue>({});
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (isOpen) {
      if (prompt) {
        setTitle(prompt.title);
        setText(prompt.text);
        setFolder(prompt.folder);
        setTagsInput(prompt.tags.join(', '));
        const isPreset = prompt.schedule && SCHEDULE_PRESETS.some(p => p.value === prompt.schedule);
        setScheduleSelect(isPreset ? prompt.schedule! : prompt.schedule ? '__other__' : '');
        setCustomSchedule(isPreset ? '' : prompt.schedule || '');
        setProject(prompt.workspace ? { workspace: prompt.workspace, access: prompt.access ?? 'read-only' } : {});
      } else {
        setTitle('');
        setText('');
        setFolder('General');
        setTagsInput('');
        setScheduleSelect('');
        setCustomSchedule('');
        setProject({});
      }
      setNewFolder('');
    }
  }, [isOpen, prompt]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useFocusTrap(dialogRef, isOpen);
  // The caret starts in Title, not on Close (LIBA-23). Declared AFTER the trap:
  // the trap focuses the first control in its own passive effect, and this one
  // must run later to win (ui/AGENTS.md, "MODALS TRAP FOCUS").
  useEffect(() => {
    if (isOpen) titleRef.current?.focus();
  }, [isOpen]);

  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    if (isOpen) {
      document.addEventListener('keydown', handleEsc);
      return () => document.removeEventListener('keydown', handleEsc);
    }
  }, [isOpen, onClose]);

  const detectedVars = useMemo(() => {
    const matches = text.match(/\{\{\s*(\w+)\s*\}\}/g) || [];
    return [...new Set(matches.map(m => m.replace(/\{\{\s*/, '').replace(/\s*\}\}/, '')))];
  }, [text]);

  const handleSubmit = () => {
    if (!title.trim() || !text.trim()) return;
    const resolvedFolder = newFolder.trim() || folder;
    const tags = tagsInput
      .split(',')
      .map(t => t.trim())
      .filter(Boolean);
    const schedule = scheduleSelect === '__other__' ? customSchedule.trim() : scheduleSelect || undefined;
    onSave({ title: title.trim(), text: text.trim(), folder: resolvedFolder, tags, schedule: schedule || undefined, workspace: project.workspace ?? '', access: project.access });
  };

  if (!isOpen) return null;

  return createPortal(
    <div className="fixed inset-0 z-modal flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-scrim" onClick={onClose} />

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="prompt-editor-title"
        className="relative w-full max-w-2xl bg-surface border border-line rounded-xl shadow-2xl flex flex-col max-h-[85dvh]"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-line shrink-0">
          <span id="prompt-editor-title" className="text-note font-semibold text-fg">
            {prompt ? 'Edit prompt' : 'New prompt'}
          </span>
          <IconButton icon={X} label="Close" onClick={onClose} />
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <Field label="Title">
            <Input
              ref={titleRef}
              type="text"
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="Prompt title"
            />
          </Field>

          <Field
            label={
              <>
                Prompt text
                <span className="ml-2 font-normal text-fg-muted">Use {'{{variable}}'} for template variables</span>
              </>
            }
          >
            <Textarea
              value={text}
              onChange={e => setText(e.target.value)}
              placeholder="Write your prompt here..."
              rows={8}
              className="font-mono resize-y"
            />
          </Field>

          {/* Detected variables */}
          {detectedVars.length > 0 && (
            <div>
              <div className="text-body font-medium text-fg-2 mb-1">Detected variables</div>
              <div className="flex flex-wrap gap-1.5">
                {detectedVars.map(v => (
                  <span key={v} className="px-2 py-0.5 rounded-full border border-line font-mono text-cap text-fg-2">
                    {v}
                  </span>
                ))}
              </div>
            </div>
          )}

          <Field label="Folder">
            <div className="flex gap-2">
              <Select value={folder} onChange={e => setFolder(e.target.value)} className="flex-1 min-w-0">
                {(folders.includes('General') ? folders : ['General', ...folders]).map(f => (
                  <option key={f} value={f}>{f}</option>
                ))}
              </Select>
              <Input
                type="text"
                id="prompt-editor-new-folder"
                aria-label="New folder"
                value={newFolder}
                onChange={e => setNewFolder(e.target.value)}
                placeholder="Or new folder..."
                className="flex-1 min-w-0"
              />
            </div>
          </Field>

          <Field label="Tags (comma-separated)">
            <Input
              type="text"
              value={tagsInput}
              onChange={e => setTagsInput(e.target.value)}
              placeholder="e.g. coding, research, daily"
            />
          </Field>

          <WorkspaceAccessSelect value={project} onChange={setProject} />

          <Field label="Schedule (optional)">
            <Select
              value={scheduleSelect}
              onChange={e => { setScheduleSelect(e.target.value); if (e.target.value !== '__other__') setCustomSchedule(''); }}
            >
              <option value="">None</option>
              {SCHEDULE_PRESETS.map(p => (
                <option key={p.value} value={p.value}>{p.label}</option>
              ))}
              <option value="__other__">Other...</option>
            </Select>
            {scheduleSelect === '__other__' && (
              <div className="mt-1.5">
                <Input
                  type="text"
                  id="prompt-editor-custom-schedule"
                  aria-label="Custom schedule"
                  aria-describedby="prompt-editor-custom-schedule-help"
                  value={customSchedule}
                  onChange={e => setCustomSchedule(e.target.value)}
                  placeholder="e.g. daily 3:00 PM, every 2 hours"
                />
                <p id="prompt-editor-custom-schedule-help" className="text-cap text-fg-muted mt-1">
                  Formats: daily HH:MM AM/PM, every N hours/minutes, weekly DAY HH:MM
                </p>
              </div>
            )}
          </Field>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-line shrink-0">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" icon={Save} onClick={handleSubmit} disabled={!title.trim() || !text.trim()}>
            {prompt ? 'Update' : 'Create'}
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
}
