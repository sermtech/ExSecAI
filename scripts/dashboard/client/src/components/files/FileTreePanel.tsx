import { useState, useCallback, useRef, useEffect, createElement, type ReactNode } from 'react';
import { Folder, FolderOpen, ChevronRight, ChevronDown, Plus, FolderPlus, RefreshCw, Eye, EyeOff, PanelLeftClose, PanelRightClose, ExternalLink } from 'lucide-react';
import RevealButton from '../RevealButton';
import { useReveal } from './useReveal';
import { useFileTree } from '../../hooks/useFileTree';
import { useFileSort } from '../../hooks/useFileSort';
import { useFileUpload } from '../../hooks/useFileUpload';
import { useWorkspace } from '../../hooks/useWorkspaces';
import { triggerDownload } from '../../lib/api/base';
import { projectFileDownloadUrl, projectDirZipUrl } from '../../lib/api/content';
import { workspaceFileDownloadUrl, workspaceDirZipUrl } from '../../lib/api/workspaces';
import type { FileTreeNode, OpenFile } from '../../lib/types';
import { sortNodes, nextTypeaheadIndex, type FileSort } from './file-utils';
import { iconForName } from '../../lib/file-types';
import { resolveDropDir, selectedDirForNode } from './drop-target';
import { useSelectedDir } from './useSelectedDir';
import { useOsFileDrop } from './useOsFileDrop';
import { encodeFileDrag, absoluteDragPath } from './dragPayload';
import { useFileActions } from './useFileActions';
import { FileActionDialog } from './FileActionDialog';
import FileSortMenu from './FileSortMenu';
import UploadButton from './UploadButton';
import DropZone from './DropZone';
import { OverflowMenu } from '../ui/OverflowMenu';
import { fileRowActions, type FileRowAction } from './file-row-actions';
import { FileContextMenu, FileRowOverflow } from './FileRowActions';

// 32px with a mouse, 44px on a finger (design Rule H2). The square before:
// layer is the WebKit rounded hit-test fix (ui/AGENTS.md).
const TOOLBAR_BTN = "relative before:absolute before:content-[''] before:-inset-px min-w-[32px] min-h-[32px] coarse:min-w-11 coarse:min-h-11 flex items-center justify-center text-fg-muted hover:text-fg hover:bg-surface-2 rounded-md transition-colors active:scale-[0.97]";
/**
 * Inline for a mouse on a wide toolbar; on a finger, or once the toolbar is
 * under 26rem (a container query on its own wrapper -- the /files tree and the
 * workspace rail are ~260-290px), these live in the toolbar's "..." instead.
 * The row used to scroll sideways with no visible scrollbar, hiding them (CODE-08).
 */
const MOUSE_ONLY = 'coarse:hidden @max-[26rem]:hidden';

interface FileTreePanelProps {
  onFileOpen: (file: OpenFile) => void;
  /** When set, browse this workspace's directory instead of the global project. */
  workspaceId?: string;
  /** When provided, renders a collapse button in the toolbar (used by the Agent left rail). */
  onCollapse?: () => void;
  /**
   * Tooltip for that button. The default names Ctrl+B because the Agent rail
   * sits on the LEFT; the IDE mounts this panel on the right, where the
   * shortcut is Ctrl+Alt+B, and a button that names the wrong key is worse
   * than one that names none.
   */
  collapseTitle?: string;
  /** Which way the collapse chevron points; the IDE's explorer closes rightward. */
  collapseSide?: 'left' | 'right';
  /** Extra controls rendered in the toolbar (e.g. the Tree|Columns view switch). */
  toolbarExtra?: ReactNode;
  /**
   * Fires with the folder currently selected in the panel ('' = root), on mount
   * with the restored selection and on every change. Lets a surface outside the
   * panel (the chat composer) know where a dropped file would land.
   */
  onSelectedDirChange?: (dir: string) => void;
  /**
   * Adds "Open terminal here" to a FOLDER's context menu, called with that
   * folder's path relative to the tree's root. Absent = no such item, so the
   * trees that do not pass it (chat side pane, IDE, Files page) are unchanged.
   */
  onOpenTerminalHere?: (dir: string) => void;
}

export default function FileTreePanel({
  onFileOpen, workspaceId, onCollapse, toolbarExtra, onSelectedDirChange, onOpenTerminalHere,
  collapseTitle = 'Hide files panel (Ctrl+B)', collapseSide = 'left',
}: FileTreePanelProps) {
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem('files.treeExpanded');
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) return new Set<string>(arr);
      }
    } catch { /* ignore */ }
    return new Set(['']);
  });
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; node: FileTreeNode } | null>(null);
  const [showHidden, setShowHidden] = useState(() => localStorage.getItem('fileTree.showHidden') === 'true');
  // The folder a toolbar/empty-space upload targets. Persisted per scope, so a
  // reload reopens on the folder you were working in, and re-derived when the
  // scope changes (the panel is not remounted on a workspace switch).
  const { selectedDir, selectDir } = useSelectedDir(workspaceId);
  const [sort, setSort] = useFileSort();
  const treeRef = useRef<HTMLDivElement | null>(null);
  const typeahead = useRef<{ buf: string; timer: ReturnType<typeof setTimeout> | null }>({ buf: '', timer: null });
  const { data: rootNode, isLoading, refetch } = useFileTree('', showHidden, workspaceId);
  // A workspace tree knows its folder on disk, so its drags carry absolute
  // paths too (dragPayload.ts#absolutePath); the project tree does not.
  const { data: workspace } = useWorkspace(workspaceId);
  const rootDir = workspaceId ? workspace?.directory : undefined;

  const uploadMutation = useFileUpload(workspaceId);
  const uploadTo = useCallback((dir: string, files: File[]) => {
    uploadMutation.mutate({ dir, files });
  }, [uploadMutation]);

  const actions = useFileActions(workspaceId);
  // One panel serves the global file browser and a workspace's rail, so the
  // reveal endpoint follows whichever scope it was mounted for.
  const revealEndpoint = workspaceId ? `/workspaces/${workspaceId}/files/reveal` : '/files/reveal';
  const reveal = useReveal();

  // Report the selection upward without re-firing when the parent hands us a
  // fresh inline callback; the ref keeps the notify effect keyed on the value.
  const notifyRef = useRef(onSelectedDirChange);
  useEffect(() => { notifyRef.current = onSelectedDirChange; }, [onSelectedDirChange]);
  useEffect(() => { notifyRef.current?.(selectedDir); }, [selectedDir]);

  const toggleShowHidden = useCallback(() => {
    setShowHidden(prev => {
      const next = !prev;
      localStorage.setItem('fileTree.showHidden', String(next));
      return next;
    });
  }, []);

  const toggleExpand = useCallback((nodePath: string) => {
    setExpandedPaths(prev => {
      const next = new Set(prev);
      if (next.has(nodePath)) next.delete(nodePath); else next.add(nodePath);
      try { localStorage.setItem('files.treeExpanded', JSON.stringify(Array.from(next))); } catch { /* ignore */ }
      return next;
    });
  }, []);

  const handleFileClick = useCallback((node: FileTreeNode) => {
    selectDir(selectedDirForNode(node));
    if (node.type === 'directory') { toggleExpand(node.path); return; }
    onFileOpen({ path: node.path, name: node.name });
  }, [selectDir, toggleExpand, onFileOpen]);

  const handleRowDrop = useCallback((node: FileTreeNode, files: File[]) => {
    uploadTo(resolveDropDir(node, selectedDir), files);
  }, [uploadTo, selectedDir]);

  const handlePanelDrop = useCallback((files: File[]) => {
    uploadTo(resolveDropDir(null, selectedDir), files);
  }, [uploadTo, selectedDir]);

  const handleContextMenu = useCallback((e: React.MouseEvent, node: FileTreeNode) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, node });
  }, []);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);

  // The ONE action list per row, behind both the right-click menu and the
  // row's touch "..." (file-row-actions.ts).
  const actionsFor = useCallback((node: FileTreeNode) => fileRowActions(node, {
    newFile: actions.requestNewFile,
    newFolder: actions.requestNewFolder,
    download: (n) => triggerDownload(workspaceId ? workspaceFileDownloadUrl(workspaceId, n.path) : projectFileDownloadUrl(n.path), n.name),
    downloadZip: (n) => triggerDownload(workspaceId ? workspaceDirZipUrl(workspaceId, n.path) : projectDirZipUrl(n.path), `${n.name}.zip`),
    rename: actions.requestRename,
    remove: actions.requestDelete,
    openTerminalHere: onOpenTerminalHere,
  }), [actions.requestNewFile, actions.requestNewFolder, actions.requestRename, actions.requestDelete, workspaceId, onOpenTerminalHere]);

  // Keyboard navigation for the tree (WAI-ARIA tree pattern, DOM-order based so
  // it works with lazily-loaded children). Delegated at the container.
  const handleTreeKeyDown = useCallback((e: React.KeyboardEvent) => {
    const active = document.activeElement as HTMLElement | null;
    if (!active || active.getAttribute('role') !== 'treeitem' || !treeRef.current?.contains(active)) return;
    const path = active.dataset.path ?? '';
    const name = active.dataset.name ?? '';
    const type = active.dataset.type === 'directory' ? 'directory' : 'file';
    const expanded = active.getAttribute('aria-expanded') === 'true';
    const items = Array.from(treeRef.current.querySelectorAll<HTMLElement>('[role="treeitem"]'));
    const idx = items.indexOf(active);
    const focusAt = (i: number) => items[Math.max(0, Math.min(items.length - 1, i))]?.focus();
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); focusAt(idx + 1); return;
      case 'ArrowUp': e.preventDefault(); focusAt(idx - 1); return;
      case 'Home': e.preventDefault(); focusAt(0); return;
      case 'End': e.preventDefault(); focusAt(items.length - 1); return;
      case 'Enter':
      case ' ':
        e.preventDefault();
        selectDir(selectedDirForNode({ path, type }));
        if (type === 'directory') toggleExpand(path);
        else onFileOpen({ path, name });
        return;
      case 'ArrowRight':
        if (type === 'directory') { e.preventDefault(); if (!expanded) toggleExpand(path); else focusAt(idx + 1); }
        return;
      case 'ArrowLeft':
        e.preventDefault();
        if (type === 'directory' && expanded) toggleExpand(path); else focusAt(idx - 1);
        return;
      case 'F2': e.preventDefault(); actions.requestRename({ path, name }); return;
      case 'Delete': e.preventDefault(); actions.requestDelete({ path, name, type }); return;
    }
    // Type-ahead: printable single chars jump to the next matching tree item.
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      const ta = typeahead.current;
      if (ta.timer) clearTimeout(ta.timer);
      ta.buf += e.key;
      ta.timer = setTimeout(() => { ta.buf = ''; }, 600);
      const names = items.map(it => it.dataset.name ?? '');
      const from = ta.buf.length === 1 ? idx : idx - 1;
      const next = nextTypeaheadIndex(names, ta.buf, from);
      if (next >= 0) focusAt(next);
    }
  }, [selectDir, toggleExpand, onFileOpen, actions]);

  const sortedRoot = rootNode?.children ? sortNodes(rootNode.children, sort) : [];

  return (
    <div className="h-full flex flex-col border-r border-line bg-surface">
      {/* Toolbar */}
      {/* One scrolling row, never an overlapping one. Six 32px actions plus the
          label need ~236px, and this panel is routinely narrower than that (the
          IDE opens it at 215px), so `justify-between` used to let the action
          cluster sit ON TOP of the label and of the collapse button -- measured:
          elementFromPoint at the chevron returned the sort menu's icon, and a
          forced click did nothing. Every child is shrink-0 and the row scrolls,
          so the collapse control stays first and reachable at any width. */}
      {/* @container on a wrapper of the toolbar ONLY: the rows' right-click
          menu is position:fixed, and a container would become its containing
          block. The row still scrolls as the last resort (contract above). */}
      <div className="@container shrink-0">
      <div className="h-10 coarse:h-12 border-b border-line flex items-center gap-1 px-3 coarse:px-1 overflow-x-auto"
        style={{ scrollbarWidth: 'none' }}>
        <div className="flex items-center gap-1.5 min-w-0 shrink-0">
          {onCollapse && (
            <button onClick={onCollapse} className={`${TOOLBAR_BTN} -ml-1.5 coarse:ml-0`} title={collapseTitle} aria-label="Hide files panel">
              {collapseSide === 'right'
                ? <PanelRightClose className="w-4 h-4" />
                : <PanelLeftClose className="w-4 h-4" />}
            </button>
          )}
          <span className="text-cap font-medium text-fg-muted coarse:pl-2">Explorer</span>
        </div>
        <div className="flex items-center gap-1 ml-auto shrink-0">
          {toolbarExtra && <div className="mr-0.5">{toolbarExtra}</div>}
          <FileSortMenu sort={sort} onChange={setSort} triggerClassName={TOOLBAR_BTN} />
          <UploadButton onFiles={handlePanelDrop} className={TOOLBAR_BTN} busy={uploadMutation.isPending} />
          <button onClick={() => actions.requestNewFile('')} className={`${TOOLBAR_BTN} ${MOUSE_ONLY}`} title="New file" aria-label="New file">
            <Plus className="w-4 h-4" />
          </button>
          <button onClick={() => actions.requestNewFolder('')} className={`${TOOLBAR_BTN} ${MOUSE_ONLY}`} title="New folder" aria-label="New folder">
            <FolderPlus className="w-4 h-4" />
          </button>
          <button onClick={toggleShowHidden} aria-pressed={showHidden} className={`${TOOLBAR_BTN} ${MOUSE_ONLY} ${showHidden ? 'text-fg bg-surface-2' : ''}`} title={showHidden ? 'Hide dotfiles' : 'Show dotfiles'} aria-label="Toggle hidden files">
            {showHidden ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
          </button>
          {/* Reveal the selected folder. This panel serves BOTH the global file
              browser and a workspace's rail, so the endpoint follows whichever
              scope it was mounted for -- one button, two scopes, no branch in
              the caller. */}
          <RevealButton
            endpoint={revealEndpoint}
            path={selectedDir || ''}
            label={false}
            title="Open this folder in Explorer"
            className={`${TOOLBAR_BTN} @max-[26rem]:hidden`}
          />
          <button onClick={() => refetch()} className={`${TOOLBAR_BTN} ${MOUSE_ONLY}`} title="Refresh" aria-label="Refresh">
            <RefreshCw className="w-4 h-4" />
          </button>
          {/* On a finger the row cannot hold nine 44px controls (the Files page
              is 375px wide on a phone, the IDE opens this panel at 215px), so
              the four least-used fold into one "..." -- the same actions, the
              same handlers. A mouse keeps them inline and never sees this. */}
          <span data-touch-overflow className="hidden coarse:flex @max-[26rem]:flex">
            <OverflowMenu
              label="files"
              actions={[
                { label: 'New file', icon: Plus, onSelect: () => actions.requestNewFile('') },
                { label: 'New folder', icon: FolderPlus, onSelect: () => actions.requestNewFolder('') },
                { label: showHidden ? 'Hide dotfiles' : 'Show dotfiles', icon: showHidden ? EyeOff : Eye, onSelect: toggleShowHidden },
                { label: 'Open in Explorer', icon: ExternalLink, onSelect: () => { void reveal({ endpoint: revealEndpoint, path: selectedDir || '' }); } },
                { label: 'Refresh', icon: RefreshCw, onSelect: () => { void refetch(); } },
              ]}
            />
          </span>
        </div>
      </div>
      </div>

      {/* Tree. The panel-level DropZone is the fallback target: rows claim the
          drags they are under (useOsFileDrop stops propagation), so anything
          reaching here was dropped on empty space and goes to the selection. */}
      <DropZone
        className="flex-1 min-h-0"
        onFiles={handlePanelDrop}
        disabled={uploadMutation.isPending}
        label={`Drop to upload to /${selectedDir || 'root'}`}
      >
        <div className="h-full overflow-y-auto py-1" role="tree" aria-label="Files" ref={treeRef} onKeyDown={handleTreeKeyDown}>
          {isLoading && <div className="px-3 py-2 text-cap text-fg-muted">Loading...</div>}
          {sortedRoot.map(child => (
            <TreeNode
              key={child.path}
              node={child}
              level={0}
              sort={sort}
              expandedPaths={expandedPaths}
              selectedDir={selectedDir}
              onToggleExpand={toggleExpand}
              onFileClick={handleFileClick}
              onContextMenu={handleContextMenu}
              actionsFor={actionsFor}
              onDropFiles={handleRowDrop}
              uploadBusy={uploadMutation.isPending}
              showHidden={showHidden}
              workspaceId={workspaceId}
              rootDir={rootDir}
            />
          ))}
        </div>
      </DropZone>

      {/* Context menu */}
      {contextMenu && (
        <FileContextMenu x={contextMenu.x} y={contextMenu.y} actions={actionsFor(contextMenu.node)} onClose={closeContextMenu} />
      )}

      {actions.dialog && <FileActionDialog key={actions.dialog.nonce} state={actions.dialog} onClose={actions.closeDialog} />}
    </div>
  );
}

// --- TreeNode ---

interface TreeNodeProps {
  node: FileTreeNode;
  level: number;
  sort: FileSort;
  expandedPaths: Set<string>;
  selectedDir: string;
  onToggleExpand: (path: string) => void;
  onFileClick: (node: FileTreeNode) => void;
  onContextMenu: (e: React.MouseEvent, node: FileTreeNode) => void;
  actionsFor: (node: FileTreeNode) => FileRowAction[];
  onDropFiles: (node: FileTreeNode, files: File[]) => void;
  uploadBusy: boolean;
  showHidden: boolean;
  workspaceId?: string;
  /** The tree root's folder on disk, when known; drags then carry `absolutePath`. */
  rootDir?: string;
}

function TreeNode({ node, level, sort, expandedPaths, selectedDir, onToggleExpand, onFileClick, onContextMenu, actionsFor, onDropFiles, uploadBusy, showHidden, workspaceId, rootDir }: TreeNodeProps) {
  const isExpanded = expandedPaths.has(node.path);
  const isSelected = node.type === 'directory' && node.path === selectedDir;

  const dropFiles = useCallback((files: File[]) => onDropFiles(node, files), [onDropFiles, node]);
  const { isOver, dropProps } = useOsFileDrop(dropFiles, uploadBusy);

  const onDragStart = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    encodeFileDrag(e.dataTransfer, {
      scope: workspaceId ? 'workspace' : 'project',
      ...(workspaceId ? { workspaceId } : {}),
      path: node.path,
      name: node.name,
      type: node.type,
      ...(rootDir ? { absolutePath: absoluteDragPath(rootDir, node.path) } : {}),
    });
    e.dataTransfer.effectAllowed = 'copy';
  }, [node, workspaceId, rootDir]);

  const stateCls = isOver
    ? 'bg-accent/10 text-fg shadow-[inset_0_0_0_1px_var(--accent-primary)]'
    : isSelected
      ? 'bg-surface-2 text-fg'
      : 'text-fg-2 hover:bg-surface-2 hover:text-fg focus-visible:bg-surface-2 focus-visible:text-fg';

  return (
    <div>
      <div
        role="treeitem"
        tabIndex={0}
        aria-level={level + 1}
        aria-expanded={node.type === 'directory' ? isExpanded : undefined}
        aria-selected={node.type === 'directory' ? isSelected : undefined}
        data-path={node.path}
        data-name={node.name}
        data-type={node.type}
        draggable
        onDragStart={onDragStart}
        {...dropProps}
        // Chat-navigator density on touch too (owner, 2026-10-22; ui/touch.ts
        // DENSE_HIT): the row's "..." is dense, and touch-target-gate skips the
        // 44px check inside this row.
        data-touch-dense="file-tree"
        className={`flex items-center gap-1 py-[5px] pr-2 mx-1 rounded-md cursor-pointer transition-colors outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent ${stateCls}`}
        style={{ paddingLeft: `${level * 12 + 8}px` }}
        onClick={() => onFileClick(node)}
        onContextMenu={(e) => onContextMenu(e, node)}
      >
        {node.type === 'directory' ? (
          <span className="w-4 h-4 flex items-center justify-center shrink-0">
            {isExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
          </span>
        ) : (
          <span className="w-4 h-4 shrink-0" />
        )}
        {node.type === 'directory' ? (
          isExpanded ? <FolderOpen className="w-4 h-4 shrink-0 text-fg-muted" /> : <Folder className="w-4 h-4 shrink-0 text-fg-muted" />
        ) : (
          createElement(iconForName(node.name), { className: 'w-4 h-4 shrink-0 text-fg-muted' })
        )}
        <span className="text-body truncate ml-1 min-w-0 flex-1">{node.name}</span>
        <FileRowOverflow name={node.name} actions={actionsFor(node)} dense />
      </div>
      {node.type === 'directory' && isExpanded && (
        <LazyChildren parentPath={node.path} level={level + 1} sort={sort} expandedPaths={expandedPaths} selectedDir={selectedDir} onToggleExpand={onToggleExpand} onFileClick={onFileClick} onContextMenu={onContextMenu} actionsFor={actionsFor} onDropFiles={onDropFiles} uploadBusy={uploadBusy} showHidden={showHidden} workspaceId={workspaceId} rootDir={rootDir} />
      )}
    </div>
  );
}

// --- LazyChildren: fetches children on demand ---

type LazyChildrenProps = Omit<TreeNodeProps, 'node'> & { parentPath: string };

function LazyChildren({ parentPath, level, sort, expandedPaths, selectedDir, onToggleExpand, onFileClick, onContextMenu, actionsFor, onDropFiles, uploadBusy, showHidden, workspaceId, rootDir }: LazyChildrenProps) {
  const { data, isLoading, isError } = useFileTree(parentPath, showHidden, workspaceId);

  if (isLoading) {
    return <div className="text-mini text-fg-muted py-1" style={{ paddingLeft: `${level * 12 + 24}px` }}>Loading...</div>;
  }
  if (isError) {
    return <div className="text-mini text-err py-1" style={{ paddingLeft: `${level * 12 + 24}px` }}>Failed to load</div>;
  }
  if (!data?.children?.length) {
    return <div className="text-mini text-fg-muted py-1 italic" style={{ paddingLeft: `${level * 12 + 24}px` }}>(empty)</div>;
  }

  return (
    <>
      {sortNodes(data.children, sort).map(child => (
        <TreeNode
          key={child.path}
          node={child}
          level={level}
          sort={sort}
          expandedPaths={expandedPaths}
          selectedDir={selectedDir}
          onToggleExpand={onToggleExpand}
          onFileClick={onFileClick}
          onContextMenu={onContextMenu}
          actionsFor={actionsFor}
          onDropFiles={onDropFiles}
          uploadBusy={uploadBusy}
          showHidden={showHidden}
          workspaceId={workspaceId}
          rootDir={rootDir}
        />
      ))}
    </>
  );
}
