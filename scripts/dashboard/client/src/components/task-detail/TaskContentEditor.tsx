import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { Plus, Save, Lightbulb, X } from 'lucide-react';
import type { AgentSummary, SkillSummary, TaskTemplate } from '../../lib/types';
import QuickInsertPalette from '../QuickInsertPalette';
import MarkdownEditor from '../markdown/MarkdownEditor';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Icon } from '../ui/Icon';

function TaskDetailTip() {
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem('task-detail-tip-dismissed') === '1'; } catch { return false; }
  });
  if (dismissed) return null;
  // Keyboard-and-mouse advice, so it is not drawn on a finger (TASKS-31).
  return (
    <div className="coarse:hidden rounded-xl border border-line bg-surface p-3 flex items-start gap-2.5">
      <Icon icon={Lightbulb} size="sm" className="text-fg-muted shrink-0 mt-0.5" />
      <p className="text-body text-fg-2 flex-1">
        <span className="font-semibold">Tip:</span> Double-click the task content to edit.
        Press <kbd className="px-1 py-0.5 rounded border border-line text-mini font-mono">Ctrl+I</kbd> to
        quick-insert agents or skills.{' '}
        <kbd className="px-1 py-0.5 rounded border border-line text-mini font-mono">Ctrl+S</kbd> saves changes.
        Change the agent under Details.
      </p>
      <IconButton
        icon={X}
        label="Dismiss tip"
        size="sm"
        className="shrink-0 -my-1"
        onClick={() => { setDismissed(true); try { localStorage.setItem('task-detail-tip-dismissed', '1'); } catch { /* noop */ } }}
      />
    </div>
  );
}

interface TaskContentEditorProps {
  content: string;
  dirty: boolean;
  /**
   * Whether Save may write: dirty AND not in an unresolved conflict with the
   * server's copy. The page decides; this section only draws it.
   */
  canSave: boolean;
  /** Shown above the editor when the file changed under unsaved edits. */
  conflict?: ReactNode;
  showPalette: boolean;
  agents: AgentSummary[];
  skills: SkillSummary[];
  templates: TaskTemplate[];
  onChange: (value: string) => void;
  onSave: () => void;
  onShowPalette: () => void;
  onClosePalette: () => void;
  onInsert: (type: 'agent' | 'skill', name: string) => void;
  onTemplateInsert: (template: TaskTemplate) => void;
}

export default function TaskContentEditor({
  content,
  dirty,
  canSave,
  conflict,
  showPalette,
  agents,
  skills,
  templates,
  onChange,
  onSave,
  onShowPalette,
  onClosePalette,
  onInsert,
  onTemplateInsert,
}: TaskContentEditorProps) {
  // ONE Save for this one editor (TASKS-15). The editor is NOT handed `onSave`,
  // because MarkdownEditor then draws a second, always-enabled Save in its
  // toolbar -- the button that wrote stale text back (TASKS-01). Ctrl+S is
  // caught here, in the capture phase, before either editor engine sees it.
  const onKeyDownCapture = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      e.stopPropagation();
      onSave();
    }
  };
  return (
    <>
      {/* Quick Tip */}
      <TaskDetailTip />

      {/* Markdown Editor */}
      <div className="rounded-xl border border-line bg-surface overflow-hidden" onKeyDownCapture={onKeyDownCapture}>
        <div className="px-3 py-2 border-b border-line flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-body font-semibold text-fg">Instructions</h2>
          <div className="flex items-center gap-2">
            {dirty && <span className="text-cap text-warn">Unsaved</span>}
            <Button size="sm" variant="ghost" icon={Plus} onClick={onShowPalette}>
              Insert agent or skill
              <span className="text-mini font-mono text-fg-muted ml-1 max-sm:hidden">Ctrl I</span>
            </Button>
            {/* Neutral, not accent: Run now is the page's one accent control. */}
            <Button size="sm" icon={Save} onClick={onSave} disabled={!canSave}>
              Save
            </Button>
          </div>
        </div>
        {conflict}
        <MarkdownEditor
          content={content}
          onChange={onChange}
          height={300}
          modeKey="task"
        />
      </div>

      {/* Quick Insert Palette */}
      <QuickInsertPalette
        isOpen={showPalette}
        agents={agents}
        skills={skills}
        templates={templates}
        onClose={onClosePalette}
        onInsert={(type, name) => {
          onInsert(type, name);
        }}
        onTemplateInsert={onTemplateInsert}
      />
    </>
  );
}
