import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { FolderOpen, Plus, X, ChevronRight } from 'lucide-react';
import { useCreateWorkspace } from '../../hooks/useWorkspaces';
import { useModels } from '../../hooks/useModels';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import ModelPicker from '../ModelPicker';
import { browseDirectories } from '../../lib/api/workspaces';
import type { Workspace } from '../../lib/types/workspace';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Icon } from '../ui/Icon';
import { Field, Input, Select } from '../ui/Field';
import { PRESET_COLORS } from '../../lib/workspace-colors';

/**
 * THE one "new workspace" flow (CODE-33, calm fixes 2026-10-27): name, folder
 * (typed or browsed), agent, model and colour. The Workspaces page and the
 * IDE's "+" project tab both open it. The IDE used to carry its own dark
 * "New Project" dialog (name and folder only) that created the same thing.
 */

const AGENT_OPTIONS = [
  { value: 'pi', label: 'Pi (default)' },
  { value: 'claude', label: 'Claude' },
  { value: 'generic', label: 'Generic CLI' },
] as const;

const LS_KEY = 'workspace-create-defaults';

function loadDefaults(): { agent: string; model: string; color: string } {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* ignore */ }
  return { agent: 'pi', model: '', color: PRESET_COLORS[0] };
}

function saveDefaults(defaults: { agent: string; model: string; color: string }) {
  localStorage.setItem(LS_KEY, JSON.stringify(defaults));
}

// --- Folder Browser Modal ---

function FolderBrowserModal({ onSelect, onClose }: { onSelect: (path: string) => void; onClose: () => void }) {
  const [currentPath, setCurrentPath] = useState('');
  const [dirs, setDirs] = useState<{ name: string; path: string }[]>([]);
  const [parent, setParent] = useState<string | null>(null);
  const [displayPath, setDisplayPath] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [newFolderName, setNewFolderName] = useState('');
  const [showNewFolder, setShowNewFolder] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);

  const load = async (browsePath: string) => {
    setLoading(true);
    setError('');
    try {
      const data = await browseDirectories(browsePath);
      setDirs(data.dirs);
      setParent(data.parent);
      setDisplayPath(data.current);
      setCurrentPath(data.current);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(''); }, []);

  // Escape closes. Nothing here is authored except an optional folder name, and
  // the browse position costs a couple of clicks to reach again.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleCreateFolder = async () => {
    if (!newFolderName.trim()) return;
    const newPath = currentPath + '/' + newFolderName.trim();
    setShowNewFolder(false);
    setNewFolderName('');
    onSelect(newPath);
    onClose();
  };

  return createPortal(
    <div className="fixed inset-0 z-modal flex items-center justify-center bg-scrim" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="folder-browser-title"
        className="bg-bg border border-line rounded-xl shadow-2xl w-full max-w-lg mx-4 p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3">
          <h3 id="folder-browser-title" className="text-note font-semibold text-fg">Browse Folders</h3>
          <IconButton icon={X} label="Close folder browser" size="sm" onClick={onClose} />
        </div>

        <div className="text-mini text-fg-muted font-mono mb-2 truncate" title={displayPath}>{displayPath}</div>

        {error && <div className="text-cap text-err mb-2">{error}</div>}

        <div className="border border-line rounded-lg max-h-60 overflow-y-auto mb-3">
          {parent !== null && (
            <button
              onClick={() => load(parent)}
              aria-label="Up to the parent folder"
              className="w-full flex items-center gap-2 px-3 min-h-8 coarse:min-h-11 text-cap hover:bg-[var(--nav-hover-bg)] transition-colors active:opacity-70 text-fg-2"
            >
              <Icon icon={FolderOpen} /> ..
            </button>
          )}
          {loading && <div className="px-3 py-2 text-cap text-fg-muted">Loading...</div>}
          {!loading && dirs.length === 0 && (
            <div className="px-3 py-2 text-cap text-fg-muted">(no subdirectories)</div>
          )}
          {dirs.map((d) => (
            <button
              key={d.path}
              onClick={() => load(d.path)}
              className="w-full flex items-center gap-2 px-3 min-h-8 coarse:min-h-11 text-cap hover:bg-[var(--nav-hover-bg)] transition-colors active:opacity-70 text-fg"
            >
              <Icon icon={FolderOpen} className="text-fg-muted" />
              <span className="truncate" title={d.name}>{d.name}</span>
              <Icon icon={ChevronRight} size="xs" className="ml-auto text-fg-muted" />
            </button>
          ))}
        </div>

        {showNewFolder && (
          <div className="flex gap-2 mb-3">
            <div className="flex-1 min-w-0">
              <Input
                type="text"
                aria-label="New folder name"
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleCreateFolder()}
                placeholder="New folder name"
                autoFocus
              />
            </div>
            <Button variant="primary" onClick={handleCreateFolder}>Create</Button>
            <Button variant="ghost" onClick={() => setShowNewFolder(false)}>Cancel</Button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button variant="ghost" icon={Plus} onClick={() => setShowNewFolder(true)}>New Folder</Button>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button variant="primary" onClick={() => { onSelect(currentPath); onClose(); }}>Select This Folder</Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// --- Create Dialog ---

export default function CreateWorkspaceDialog({ onClose, onCreated }: {
  onClose: () => void;
  /** The created workspace: the Workspaces page opens it, the IDE selects its tab. */
  onCreated: (workspace: Workspace) => void;
}) {
  const defaults = loadDefaults();
  const [name, setName] = useState('');
  const [directory, setDirectory] = useState('');
  const [agent, setAgent] = useState(defaults.agent);
  const [model, setModel] = useState(defaults.model);
  const [color, setColor] = useState(defaults.color);
  const [showBrowser, setShowBrowser] = useState(false);
  const createMutation = useCreateWorkspace();
  const { models } = useModels();
  const dialogRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  // Suspended while the folder browser is up: that is a second modal layer on
  // top of this one, with its own trap, and two live traps would each try to
  // pull Tab back to their own first element.
  useFocusTrap(dialogRef, !showBrowser);

  /*
   * Replaces the Name field's `autoFocus`, which is applied during the commit
   * and would therefore be overridden by the trap's own initial focus (the
   * header's close button). Declared after the trap, so this one lands last.
   */
  useEffect(() => { nameRef.current?.focus(); }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !directory.trim()) return;
    saveDefaults({ agent, model, color });
    try {
      const ws = await createMutation.mutateAsync({
        name: name.trim(),
        directory: directory.trim(),
        agent: agent || undefined,
        model: model || undefined,
        color,
      });
      onClose();
      onCreated(ws);
    } catch {
      // Error is shown via mutation state
    }
  };

  return createPortal(
    <>
      <div className="fixed inset-0 z-overlay flex items-center justify-center bg-scrim" onClick={onClose}>
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-workspace-title"
          className="bg-bg border border-line rounded-xl shadow-2xl w-full max-w-md mx-4 p-4 sm:p-6 max-h-[90dvh] overflow-y-auto"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between mb-4">
            <h2 id="new-workspace-title" className="text-title text-fg">New Workspace</h2>
            <IconButton icon={X} label="Close new workspace" size="sm" onClick={onClose} />
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <Field label="Name">
              <Input
                type="text"
                ref={nameRef}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="My Project"
              />
            </Field>

            <Field label="Directory Path" help="Absolute or relative path. The folder will be created if it doesn't exist.">
              <div className="flex gap-2">
                <div className="flex-1 min-w-0">
                  <Input
                    type="text"
                    value={directory}
                    onChange={(e) => setDirectory(e.target.value)}
                    placeholder="C:/Projects/my-project"
                    className="font-mono"
                  />
                </div>
                <Button onClick={() => setShowBrowser(true)}>Browse</Button>
              </div>
            </Field>

            <Field label="Agent">
              <Select value={agent} onChange={(e) => setAgent(e.target.value)}>
                {AGENT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </Select>
            </Field>

            {agent === 'pi' && (
              <div>
                <span className="block text-body font-medium text-fg-2 mb-1">Model</span>
                <ModelPicker
                  models={models || []}
                  value={model}
                  onChange={(v) => setModel(v || '')}
                  compact
                />
              </div>
            )}

            <fieldset>
              <legend className="block text-body font-medium text-fg-2 mb-1">Color</legend>
              {/* 24px ink in a SQUARE 28px button (44 on a finger): WebKit
                  hit-tests the rounded shape, so the round dot is a child and
                  the button itself stays square. */}
              <div className="flex flex-wrap gap-1 coarse:gap-2">
                {PRESET_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Color ${c}`}
                    title={`Color ${c}`}
                    aria-pressed={color === c}
                    onClick={() => setColor(c)}
                    className="group/swatch w-7 h-7 coarse:w-11 coarse:h-11 flex items-center justify-center"
                  >
                    <span
                      aria-hidden="true"
                      className={`w-6 h-6 rounded-full transition-transform ${color === c ? 'ring-2 ring-offset-2 ring-offset-bg ring-accent scale-110' : 'group-hover/swatch:scale-110'}`}
                      style={{ backgroundColor: c }}
                    />
                  </button>
                ))}
              </div>
            </fieldset>

            {createMutation.isError && (
              <div className="text-cap text-err bg-err/10 px-3 py-2 rounded-md">
                {(createMutation.error as Error).message}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
              <Button
                type="submit"
                variant="primary"
                disabled={!name.trim() || !directory.trim() || createMutation.isPending}
              >
                {createMutation.isPending ? 'Creating...' : 'Create Workspace'}
              </Button>
            </div>
          </form>
        </div>
      </div>
      {showBrowser && (
        <FolderBrowserModal
          onSelect={(p) => setDirectory(p)}
          onClose={() => setShowBrowser(false)}
        />
      )}
    </>,
    document.body,
  );
}
