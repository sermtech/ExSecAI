import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X, Save, Zap, Check, AlertTriangle } from 'lucide-react';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { fetchSkill, updateSkill } from '../lib/api';
import { useConfirm } from '../contexts/confirm-context-value';
import MarkdownEditor from './markdown/MarkdownEditor';
import RemoteChangedNotice from './RemoteChangedNotice';
import { useExternalDraft } from '../hooks/useExternalDraft';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { Icon } from './ui/Icon';

interface SkillEditorModalProps {
  isOpen: boolean;
  skillName: string;
  onClose: () => void;
}

export default function SkillEditorModal({ isOpen, skillName, onClose }: SkillEditorModalProps) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  // A save SUCCEEDING is a word beside Save in the header, which has room for
  // it; a banner above the editor pushed the document down on every save
  // (LIBA-18). A FAILURE still gets its own row: an error is read, not glanced.
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, isOpen);

  const { data: skill, isLoading, error: fetchError } = useQuery({
    queryKey: ['skill', skillName],
    queryFn: () => fetchSkill(skillName),
    enabled: isOpen && !!skillName,
  });
  const readOnly = skill?.editable === false;

  // See AgentEditorModal: the draft is never re-seeded from the query while it
  // is dirty, and a reopen starts from the server's current copy.
  const draft = useExternalDraft(skill?.content ?? '', isOpen ? skillName : '');
  const content = draft.value;
  const dirty = draft.dirty;

  const saveMutation = useMutation({
    mutationFn: (newContent: string) => updateSkill(skillName, { content: newContent }),
    onSuccess: (_d, saved) => {
      draft.markSaved(saved);
      setSaveError(null);
      setSaved(true);
      qc.invalidateQueries({ queryKey: ['skills'] });
      qc.invalidateQueries({ queryKey: ['skill', skillName] });
      setTimeout(() => setSaved(false), 3000);
    },
    onError: (err: Error) => {
      setSaved(false);
      setSaveError(err.message);
    },
  });

  // Reset the save status when the modal opens. The draft resets itself: its
  // identity is the skill name only while open.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (isOpen) { setSaved(false); setSaveError(null); }
  }, [isOpen]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Consolidated keyboard handler
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyboard = async (e: KeyboardEvent) => {
      // Ctrl/Cmd+S to save
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        if (!readOnly && dirty && !saveMutation.isPending) {
          saveMutation.mutate(content);
        }
        return;
      }

      // Escape to close
      if (e.key === 'Escape') {
        if (dirty) {
          if (await confirm({ title: 'Discard unsaved changes?', message: 'Your edits to this skill will be lost.', confirmLabel: 'Discard' })) onClose();
        } else {
          onClose();
        }
        return;
      }
    };

    document.addEventListener('keydown', handleKeyboard);
    return () => document.removeEventListener('keydown', handleKeyboard);
  }, [isOpen, dirty, content, saveMutation, onClose, readOnly, confirm]);

  const handleSave = () => {
    if (readOnly || !dirty || saveMutation.isPending) return;
    saveMutation.mutate(content);
  };

  const handleClose = async () => {
    if (dirty) {
      if (!await confirm({ title: 'Discard unsaved changes?', message: 'Your edits to this skill will be lost.', confirmLabel: 'Discard' })) return;
    }
    onClose();
  };

  if (!isOpen) return null;

  return createPortal(
    <div className="fixed inset-0 z-modal flex items-center justify-center p-4">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-scrim" onClick={handleClose} />

      {/* Modal */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="skill-editor-title"
        className="relative w-full max-w-4xl h-[85dvh] bg-surface border border-line rounded-xl shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-line shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Icon icon={Zap} size="sm" className="shrink-0 text-fg-muted" />
            <span id="skill-editor-title" className="text-note font-semibold text-fg truncate" title={skillName}>{skillName}</span>
            {readOnly && (
              <span className="text-cap text-fg-muted shrink-0">
                Read-only{skill?.source ? ` - ${skill.source}` : ''}
              </span>
            )}
            {dirty && !readOnly && <span className="w-2 h-2 rounded-full bg-warn shrink-0" title="Unsaved changes" />}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {saved && (
              <span role="status" className="inline-flex items-center gap-1 text-cap font-medium text-ok">
                <Icon icon={Check} size="xs" /> Saved
              </span>
            )}
            {!readOnly && (
              <Button
                variant={dirty ? 'primary' : 'secondary'}
                size="sm"
                icon={Save}
                onClick={handleSave}
                disabled={!dirty}
                loading={saveMutation.isPending}
              >
                {saveMutation.isPending ? 'Saving...' : 'Save'}
              </Button>
            )}
            <IconButton icon={X} label="Close" onClick={handleClose} />
          </div>
        </div>

        {saveError && (
          <div role="alert" className="mx-4 mt-3 flex items-center gap-2 px-3 py-2 rounded-lg text-body font-medium shrink-0 border text-err border-err/30">
            <Icon icon={AlertTriangle} size="sm" />
            {saveError}
          </div>
        )}

        {/* Content */}
        <div className="flex-1 min-h-0 overflow-hidden p-4">
          {isLoading && (
            <div className="h-full flex items-center justify-center text-fg-2">
              Loading...
            </div>
          )}

          {fetchError && (
            <div className="h-full flex items-center justify-center text-err">
              Failed to load skill
            </div>
          )}

          {!isLoading && !fetchError && skill && (
            <div className="h-full flex flex-col">
              <RemoteChangedNotice draft={draft} what="This skill" />
              {/* A global skill is a viewer: rendered, with no Save, no Source
                  toggle and no Ctrl+S that silently did nothing (LIBA-09). */}
              <MarkdownEditor
                content={content}
                onChange={draft.setValue}
                readOnly={readOnly}
                onSave={readOnly ? undefined : handleSave}
                dirty={dirty}
                // ONE Save: the header's. Ctrl+S still saves (LIBA-18).
                hideToolbarSave
                filePath={`${skillName}.md`}
                modeKey="skill"
                className="flex-1 min-h-0 !rounded-none !border-0"
              />
            </div>
          )}
        </div>

        {/* Status bar */}
        <div className="h-6 border-t border-line flex items-center justify-between px-3 text-cap text-fg-muted bg-surface-2 shrink-0">
          <span>Markdown</span>
          {!readOnly && <span>Ctrl+S to save</span>}
        </div>
      </div>
    </div>,
    document.body
  );
}
