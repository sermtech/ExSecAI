import { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Save, Lightbulb, X, Shield, AlertTriangle } from 'lucide-react';
import { fetchMemoryFiles, updateMemoryFile } from '../../lib/api';
import type { MemoryFile } from '../../lib/types';
import { useGlobalGuardrails, useUpdateGlobalGuardrails } from '../../hooks/useSettings';
import { useToast } from '../../hooks/useToast';
import { useConfirm } from '../../contexts/confirm-context-value';
import MarkdownEditor from '../markdown/MarkdownEditor';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Icon } from '../ui/Icon';
import { Select } from '../ui/Field';
import { GLOBAL_GUARDRAILS_TAB, MEMORY_ACTIVE_TAB_KEY, fileGroupOf, getDescription, groupFiles, shortName } from './memory-files';

const SimpleMonacoEditor = lazy(() => import('../files/SimpleMonacoEditor'));

const TIP_TEXT = (
  <>
    Memory files define how your AI agents understand you
    and behave. Edit <strong>core.md</strong> to update your profile and preferences,{' '}
    <strong>SOUL.md</strong> to shape agent personality, <strong>learnings.md</strong> for operational patterns,
    and <strong>personal/learnings.md</strong> for durable observations about you. Changes take effect on the next agent session.
  </>
);

function MemoryTip() {
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem('memory-tip-dismissed') === '1'; } catch { return false; }
  });
  if (dismissed) return null;
  const dismiss = (
    <IconButton
      icon={X}
      label="Dismiss tip"
      size="sm"
      onClick={() => { setDismissed(true); try { localStorage.setItem('memory-tip-dismissed', '1'); } catch { /* noop */ } }}
      className="shrink-0 -my-1"
    />
  );
  return (
    <>
      {/* Desktop: the whole tip. */}
      <div className="max-lg:hidden rounded-lg p-3 border border-line bg-surface flex items-start gap-2.5">
        <Icon icon={Lightbulb} size="sm" className="text-fg-muted mt-0.5" />
        <p className="text-body text-fg-2 flex-1">
          <span className="font-semibold text-fg">Tip:</span> {TIP_TEXT}
        </p>
        {dismiss}
      </div>
      {/* Phone: one line that opens, so the files come first (LIBB-31). */}
      <div className="lg:hidden rounded-lg px-3 py-1 border border-line bg-surface flex items-start gap-2.5">
        <details className="flex-1 min-w-0 group">
          <summary className="flex items-center gap-2 min-h-11 cursor-pointer text-body text-fg-2 list-none">
            <Icon icon={Lightbulb} size="sm" className="text-fg-muted" />
            <span className="font-semibold text-fg">Tip:</span> what these files do
          </summary>
          <p className="text-body text-fg-2 pb-2">{TIP_TEXT}</p>
        </details>
        <div className="pt-1.5">{dismiss}</div>
      </div>
    </>
  );
}

function isMarkdown(name: string): boolean {
  return name.endsWith('.md');
}

interface MemoryFilesViewProps {
  /** Forwarded save button: parent can request save via this ref */
  onDirtyChange?: (dirty: boolean) => void;
  onSaveRef?: React.MutableRefObject<(() => void) | null>;
}

export default function MemoryFilesView({ onDirtyChange, onSaveRef }: MemoryFilesViewProps = {}) {
  const { data: files, isLoading } = useQuery({ queryKey: ['memory'], queryFn: fetchMemoryFiles });
  const { data: globalGuardrailsData } = useGlobalGuardrails();
  const globalGuardrailsMut = useUpdateGlobalGuardrails();
  const [activeTab, setActiveTab] = useState<string>(() => {
    try { return localStorage.getItem(MEMORY_ACTIVE_TAB_KEY) || ''; } catch { return ''; }
  });
  const [content, setContent] = useState('');
  const [dirty, setDirty] = useState(false);
  // Which tab `content` belongs to, and the disk text it was loaded from. The
  // editor is drawn, and Save allowed, only once `loadedTab === activeTab`: a
  // tab restored from localStorage (a reload, or a Search hit) used to show ''
  // and its Save wrote that '' over the real file (LIBB-01).
  const [loadedTab, setLoadedTab] = useState<string | null>(null);
  const [diskBase, setDiskBase] = useState('');
  const { showToast } = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();

  const saveMutation = useMutation({
    mutationFn: ({ file, content: c }: { file: string; content: string }) => updateMemoryFile(file, c),
    onSuccess: (_res, { file, content: saved }) => {
      setDiskBase(saved);
      setDirty(false);
      showToast('success', 'Saved successfully', 3000);
      // Put what was written into the cache before refetching, so the stale
      // copy cannot read as a change made on disk by someone else.
      qc.setQueryData<MemoryFile[]>(['memory'], prev => prev?.map(f => (f.name === file ? { ...f, content: saved } : f)));
      qc.invalidateQueries({ queryKey: ['memory'] });
    },
    onError: (err: Error) => { showToast('error', err.message); },
  });

  useEffect(() => {
    if (activeTab) {
      try { localStorage.setItem(MEMORY_ACTIVE_TAB_KEY, activeTab); } catch { /* ignore */ }
    }
  }, [activeTab]);

  // The server's copy of the open tab; undefined until it has arrived.
  const serverContent = activeTab === GLOBAL_GUARDRAILS_TAB
    ? globalGuardrailsData?.content
    : files?.find(f => f.name === activeTab)?.content;
  const loaded = loadedTab !== null && loadedTab === activeTab;

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (files && files.length > 0 && (!activeTab || (activeTab !== GLOBAL_GUARDRAILS_TAB && !files.find(f => f.name === activeTab)))) {
      setActiveTab(files[0].name);
    }
  }, [files, activeTab]);

  // Load the open tab whenever its server copy is available, and follow a
  // change made on disk while there are no local edits. With local edits the
  // change is SHOWN (diskChanged below), never applied over them.
  useEffect(() => {
    if (!activeTab || serverContent === undefined) return;
    if (loadedTab !== activeTab) {
      setContent(serverContent);
      setDiskBase(serverContent);
      setDirty(false);
      setLoadedTab(activeTab);
      return;
    }
    if (!dirty && serverContent !== diskBase) {
      setContent(serverContent);
      setDiskBase(serverContent);
    }
  }, [activeTab, serverContent, loadedTab, dirty, diskBase]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const diskChanged = loaded && dirty && serverContent !== undefined && serverContent !== diskBase;
  const canSave = loaded && dirty;

  const handleTabChange = async (tabKey: string) => {
    if (dirty && !await confirm({ title: 'Discard unsaved changes?', message: 'Your edits to this file will be lost.', confirmLabel: 'Discard' })) return;
    setActiveTab(tabKey);
    setDirty(false);
    setLoadedTab(null);
  };

  const loadDiskVersion = () => {
    if (serverContent === undefined) return;
    setContent(serverContent);
    setDiskBase(serverContent);
    setDirty(false);
  };

  const handleSave = useCallback(() => {
    if (!canSave) return;
    if (activeTab === GLOBAL_GUARDRAILS_TAB) {
      const saved = content;
      globalGuardrailsMut.mutate(saved, { onSuccess: () => { setDiskBase(saved); setDirty(false); } });
      return;
    }
    if (activeTab.endsWith('.json')) {
      try { JSON.parse(content); } catch (e) {
        showToast('error', `Invalid JSON: ${(e as Error).message}`);
        return;
      }
    }
    saveMutation.mutate({ file: activeTab, content });
  }, [canSave, activeTab, content, saveMutation, globalGuardrailsMut, showToast]);

  // Expose save to parent
  useEffect(() => {
    if (onSaveRef) onSaveRef.current = handleSave;
  }, [onSaveRef, handleSave]);

  // Propagate dirty state to parent
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); handleSave(); }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [handleSave]);

  const activeFile = activeTab !== GLOBAL_GUARDRAILS_TAB ? files?.find(f => f.name === activeTab) : undefined;
  const groups = files ? groupFiles(files) : [];
  const description = activeTab ? getDescription(activeTab) : '';
  const onEdit = (val: string) => { setContent(val); setDirty(true); };
  const editorSave = canSave ? handleSave : undefined;

  const tabButton = (key: string, label: React.ReactNode, mono: boolean) => (
    <button
      key={key}
      onClick={() => { void handleTabChange(key); }}
      aria-pressed={activeTab === key}
      className={`active:opacity-70 min-h-7 coarse:min-h-11 px-2.5 py-1 text-cap ${mono ? 'font-mono' : 'font-medium'} rounded-md transition-colors whitespace-nowrap flex items-center gap-1.5 ${activeTab === key ? 'bg-surface-2 text-fg' : 'text-fg-2 hover:text-fg hover:bg-surface-2'}`}
    >
      {label}
      {dirty && activeTab === key && <span className="w-1.5 h-1.5 rounded-full bg-warn" title="Unsaved changes" />}
    </button>
  );

  return (
    /* Long unbreakable strings in the rendered markdown (Google Doc URLs, curl
       one-liners, Windows paths) are wider than a phone and the surrounding
       card clips them, so they wrap here. Scoped to this view rather than to
       the shared `.prose-markdown` rules, which eight other surfaces use. */
    <div className="space-y-4 [&_a]:break-words [&_code]:break-words">
      <MemoryTip />

      {/* File picker. Core and System are a handful of buttons; Daily is one
          select (75+ files were a 1,532px wall on a phone and an 8,870px strip
          on desktop), newest first. On a phone a native select opens the
          system picker sheet. */}
      <div className="flex items-center gap-x-1 gap-y-2 flex-wrap">
        {groups.map((group, gi) => (
          <div key={group.label} className="flex items-center gap-1 flex-wrap min-w-0">
            {gi > 0 && <div className="w-px h-4 bg-line mx-1 shrink-0" />}
            <span className="text-cap text-fg-muted px-1 shrink-0">
              {group.label}
            </span>
            {group.label === 'Core' && tabButton(GLOBAL_GUARDRAILS_TAB, <><Icon icon={Shield} size="xs" />Global Guardrails</>, false)}
            {group.label === 'Daily' ? (
              <div className="min-w-0 max-w-full">
                <Select
                  aria-label="Daily file"
                  value={fileGroupOf(activeTab) === 'Daily' ? activeTab : ''}
                  onChange={e => { if (e.target.value) void handleTabChange(e.target.value); }}
                  className="min-w-0 max-w-full font-mono"
                >
                  <option value="">{`Pick a day (${group.files.length})`}</option>
                  {[...group.files].sort((x, y) => y.name.localeCompare(x.name)).map(f => (
                    <option key={f.name} value={f.name}>{shortName(f.name)}{dirty && activeTab === f.name ? ' (unsaved)' : ''}</option>
                  ))}
                </Select>
              </div>
            ) : (
              group.files.map(file => tabButton(file.name, shortName(file.name), true))
            )}
          </div>
        ))}
        {/* Save: primary only while there is something to save */}
        <div className="ml-auto">
          <Button
            variant={canSave ? 'primary' : 'secondary'}
            size="sm"
            icon={Save}
            onClick={handleSave}
            disabled={!canSave || saveMutation.isPending}
          >
            {saveMutation.isPending ? 'Saving...' : 'Save'}
          </Button>
        </div>
      </div>

      {description && <p className="text-cap text-fg-muted -mt-2">{description}</p>}

      {diskChanged && (
        <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-warn/40 bg-warn/10 p-3">
          <Icon icon={AlertTriangle} size="sm" className="text-warn mt-0.5 shrink-0" />
          <p className="text-body text-fg-2 flex-1 min-w-0">
            This file changed on disk while you were editing it (an agent may have written to it).
            Saving now replaces that version with yours.
          </p>
          <Button variant="secondary" size="sm" onClick={loadDiskVersion} className="shrink-0">Load disk version</Button>
        </div>
      )}

      {(isLoading || (activeTab && !loaded)) && <div className="skeleton h-96 w-full rounded-lg" />}

      {loaded && activeTab === GLOBAL_GUARDRAILS_TAB && (
        <MarkdownEditor content={content} onChange={onEdit} onSave={editorSave} height={500} filePath="guardrails.md" modeKey="memory" />
      )}

      {loaded && activeFile && isMarkdown(activeFile.name) && (
        <MarkdownEditor content={content} onChange={onEdit} onSave={editorSave} height={500} filePath={activeFile.name} modeKey="memory" />
      )}

      {loaded && activeFile && !isMarkdown(activeFile.name) && (
        <div className="rounded-lg overflow-hidden border border-line bg-surface" style={{ height: 500 }}>
          <Suspense fallback={<div className="h-full flex items-center justify-center text-fg-muted text-body">Loading editor...</div>}>
            <SimpleMonacoEditor content={content} filePath={activeFile.name} onChange={onEdit} onSave={editorSave} />
          </Suspense>
        </div>
      )}
    </div>
  );
}
