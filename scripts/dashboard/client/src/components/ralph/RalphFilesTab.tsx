import { useState, useCallback, createElement } from 'react';
import {
  Folder, FolderOpen,
  ChevronRight, ChevronDown, Plus, FolderPlus, RefreshCw, Eye, EyeOff,
} from 'lucide-react';
import {
  useRalphFileTree, useCreateRalphFile, useRenameRalphFile, useDeleteRalphFile,
} from '../../hooks/useRalphFiles';
import { useConfirm } from '../../contexts/confirm-context-value';
import { FilePreviewModal } from '../files/FilePreviewModal';
import RevealButton from '../RevealButton';
import { IconButton } from '../ui/IconButton';
import { FileContextMenu, FileRowOverflow } from '../files/FileRowActions';
import { fileRowActions, type FileRowAction } from '../files/file-row-actions';
import { ralphFileContentUrl, ralphFileRawUrl, ralphFileDownloadUrl } from '../../lib/api/ralph';
import { iconForName } from '../../lib/file-types';
import type { FileTreeNode } from '../../lib/types';


// RevealButton is shared; this is the 28px / 44px-on-touch box IconButton uses.
const REVEAL_CLASS = "relative before:absolute before:inset-0 before:content-[''] w-7 h-7 coarse:min-w-11 coarse:min-h-11 inline-flex items-center justify-center rounded-md text-fg-2 hover:text-fg hover:bg-[var(--nav-hover-bg)] transition-colors active:opacity-70";

function getParentPath(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx >= 0 ? filePath.substring(0, idx) : '';
}

interface RalphFilesTabProps {
  loopId: string;
  directory: string;
}

export function RalphFilesTab({ loopId, directory }: RalphFilesTabProps) {
  const confirm = useConfirm();
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set(['']));
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; node: FileTreeNode } | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);

  const { data: rootNode, isLoading, refetch } = useRalphFileTree(loopId, '', showHidden);
  const createMut = useCreateRalphFile(loopId);
  const renameMut = useRenameRalphFile(loopId);
  const deleteMut = useDeleteRalphFile(loopId);

  const toggleExpand = useCallback((nodePath: string) => {
    setExpandedPaths(prev => {
      const next = new Set(prev);
      if (next.has(nodePath)) next.delete(nodePath);
      else next.add(nodePath);
      return next;
    });
  }, []);

  const handleFileClick = useCallback((node: FileTreeNode) => {
    if (node.type === 'directory') {
      toggleExpand(node.path);
      return;
    }
    setSelectedFile(node.path);
  }, [toggleExpand]);

  const handleContextMenu = useCallback((e: React.MouseEvent, node: FileTreeNode) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, node });
  }, []);

  const closeContextMenu = useCallback(() => setContextMenu(null), []);

  const createIn = useCallback((base: string, type: 'file' | 'directory') => {
    const label = type === 'file' ? 'File' : 'Folder';
    const name = prompt(`${label} name:`);
    if (!name) return;
    createMut.mutate({ path: base ? base + '/' + name : name, type });
  }, [createMut]);

  const renameNode = useCallback((node: FileTreeNode) => {
    const newName = prompt('New name:', node.name);
    if (!newName || newName === node.name) return;
    const parentPath = getParentPath(node.path);
    renameMut.mutate({ oldPath: node.path, newPath: parentPath ? parentPath + '/' + newName : newName });
  }, [renameMut]);

  const removeNode = useCallback(async (node: FileTreeNode) => {
    if (!await confirm({ title: 'Delete "' + node.name + '"?', confirmLabel: 'Delete' })) return;
    deleteMut.mutate(node.path);
  }, [deleteMut, confirm]);

  const encodedLoopId = encodeURIComponent(loopId);
  const actionsFor = useCallback((node: FileTreeNode): FileRowAction[] => fileRowActions(node, {
    newFile: base => createIn(base, 'file'),
    newFolder: base => createIn(base, 'directory'),
    download: n => { window.location.href = ralphFileDownloadUrl(loopId, n.path); },
    downloadZip: n => { window.location.href = `/api/ralph-loops/${encodedLoopId}/files/download-zip?path=${encodeURIComponent(n.path)}`; },
    rename: renameNode,
    remove: n => { void removeNode(n); },
  }), [createIn, renameNode, removeNode, loopId, encodedLoopId]);

  const handleRootCreate = useCallback((type: 'file' | 'directory') => {
    const label = type === 'file' ? 'File' : 'Folder';
    const name = prompt(`${label} name:`);
    if (!name) return;
    createMut.mutate({ path: name, type });
  }, [createMut]);

  // URL builders for FilePreviewModal
  const getFileContentUrl = useCallback((fp: string) => ralphFileContentUrl(loopId, fp), [loopId]);
  const getFileRawUrl = useCallback((fp: string) => ralphFileRawUrl(loopId, fp), [loopId]);
  const getFileDownloadUrl = useCallback((fp: string) => ralphFileDownloadUrl(loopId, fp), [loopId]);
  const getSaveUrl = useCallback(
    (_fp: string) => `/api/ralph-loops/${encodedLoopId}/files/content`,
    [encodedLoopId],
  );
  const getDeleteUrl = useCallback(
    (fp: string) => `/api/ralph-loops/${encodedLoopId}/files?path=${encodeURIComponent(fp)}`,
    [encodedLoopId],
  );

  const truncDir = directory.length > 60 ? '...' + directory.slice(-57) : directory;

  return (
    <div className="flex flex-col h-full">
      {/* Toolbar */}
      <div className="min-h-10 border-b border-line flex items-center justify-between gap-2 px-3 shrink-0">
        <span className="text-mini text-fg-muted truncate min-w-0" title={directory}>{truncDir}</span>
        <div className="flex items-center gap-1 shrink-0">
          <IconButton icon={Plus} label="New file" size="sm" onClick={() => handleRootCreate('file')} />
          <IconButton icon={FolderPlus} label="New folder" size="sm" onClick={() => handleRootCreate('directory')} />
          <IconButton icon={showHidden ? Eye : EyeOff} label={showHidden ? 'Hide dotfiles' : 'Show dotfiles'} size="sm" pressed={showHidden} onClick={() => setShowHidden(p => !p)} />
          <IconButton icon={RefreshCw} label="Refresh" size="sm" onClick={() => refetch()} />
          <RevealButton
            endpoint={`/ralph-loops/${loopId}/files/reveal`}
            path={selectedFile || ''}
            label={false}
            title={selectedFile ? `Show ${selectedFile} in Explorer` : 'Open this loop folder in Explorer'}
            className={REVEAL_CLASS}
          />
        </div>
      </div>

      {/* Tree */}
      <div className="flex-1 overflow-y-auto py-1">
        {isLoading && (
          <div className="px-3 py-2 text-cap text-fg-muted">Loading...</div>
        )}
        {!isLoading && rootNode?.children?.map(child => (
          <TreeNode
            key={child.path}
            node={child}
            level={0}
            expandedPaths={expandedPaths}
            onToggleExpand={toggleExpand}
            onFileClick={handleFileClick}
            onContextMenu={handleContextMenu}
            actionsFor={actionsFor}
            showHidden={showHidden}
            loopId={loopId}
          />
        ))}
        {!isLoading && (!rootNode?.children || rootNode.children.length === 0) && (
          <div className="px-3 py-4 text-center text-cap text-fg-muted">
            Directory is empty
          </div>
        )}
      </div>

      {/* Context menu (a mouse); the same list is each row's touch "..." */}
      {contextMenu && (
        <FileContextMenu x={contextMenu.x} y={contextMenu.y} actions={actionsFor(contextMenu.node)} onClose={closeContextMenu} />
      )}

      {/* File Preview Modal */}
      {selectedFile && (
        <FilePreviewModal
          isOpen={!!selectedFile}
          onClose={() => setSelectedFile(null)}
          filePath={selectedFile}
          onDelete={() => {
            deleteMut.mutate(selectedFile);
            setSelectedFile(null);
          }}
          getContentUrl={getFileContentUrl}
          getRawUrl={getFileRawUrl}
          getDownloadUrl={getFileDownloadUrl}
          getSaveUrl={getSaveUrl}
          getDeleteUrl={getDeleteUrl}
          saveMethod="POST"
          buildSavePayload={(fp, content, expectedModified) => ({ path: fp, content, expectedModified })}
        />
      )}
    </div>
  );
}

// --- Tree Node ---

interface TreeNodeProps {
  node: FileTreeNode;
  level: number;
  expandedPaths: Set<string>;
  onToggleExpand: (path: string) => void;
  onFileClick: (node: FileTreeNode) => void;
  onContextMenu: (e: React.MouseEvent, node: FileTreeNode) => void;
  actionsFor: (node: FileTreeNode) => FileRowAction[];
  showHidden: boolean;
  loopId: string;
}

function TreeNodeIcon({ node, isExpanded }: { node: FileTreeNode; isExpanded: boolean }) {
  const iconColor = node.type === 'directory' ? 'text-fg-2' : 'text-fg-muted';
  const cls = `w-4 h-4 shrink-0 ${iconColor}`;
  if (node.type === 'directory') {
    return isExpanded ? <FolderOpen className={cls} /> : <Folder className={cls} />;
  }
  return createElement(iconForName(node.name), { className: cls });
}

function TreeNode({ node, level, expandedPaths, onToggleExpand, onFileClick, onContextMenu, actionsFor, showHidden, loopId }: TreeNodeProps) {
  const isExpanded = expandedPaths.has(node.path);

  return (
    <div>
      <div
        className="flex items-center pr-2 hover:bg-[var(--nav-hover-bg)] text-fg-2 hover:text-fg transition-colors"
        onContextMenu={e => onContextMenu(e, node)}
      >
        <button
          type="button"
          onClick={() => onFileClick(node)}
          aria-expanded={node.type === 'directory' ? isExpanded : undefined}
          className="flex-1 min-w-0 flex items-center gap-1 py-[3px] coarse:min-h-11 text-left active:opacity-70"
          style={{ paddingLeft: `${level * 14 + 8}px` }}
        >
          {node.type === 'directory' ? (
            <span className="w-4 h-4 flex items-center justify-center shrink-0">
              {isExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            </span>
          ) : (
            <span className="w-4 h-4 shrink-0" />
          )}
          <TreeNodeIcon node={node} isExpanded={isExpanded} />
          <span className="text-body truncate ml-1" title={node.name}>{node.name}</span>
        </button>
        <FileRowOverflow name={node.name} actions={actionsFor(node)} />
      </div>
      {node.type === 'directory' && isExpanded && (
        <LazyChildren
          parentPath={node.path}
          level={level + 1}
          expandedPaths={expandedPaths}
          onToggleExpand={onToggleExpand}
          onFileClick={onFileClick}
          onContextMenu={onContextMenu}
          actionsFor={actionsFor}
          showHidden={showHidden}
          loopId={loopId}
        />
      )}
    </div>
  );
}

// --- Lazy-loaded children ---

function LazyChildren({ parentPath, level, expandedPaths, onToggleExpand, onFileClick, onContextMenu, actionsFor, showHidden, loopId }: Omit<TreeNodeProps, 'node'> & { parentPath: string }) {
  const { data, isLoading, isError } = useRalphFileTree(loopId, parentPath, showHidden);

  if (isLoading) {
    return <div className="text-mini text-fg-muted py-1" style={{ paddingLeft: `${level * 14 + 24}px` }}>Loading...</div>;
  }
  if (isError) {
    return <div className="text-mini text-err py-1" style={{ paddingLeft: `${level * 14 + 24}px` }}>Failed to load</div>;
  }
  if (!data?.children?.length) {
    return <div className="text-mini text-fg-muted py-1 italic" style={{ paddingLeft: `${level * 14 + 24}px` }}>(empty)</div>;
  }

  return (
    <>
      {data.children.map(child => (
        <TreeNode
          key={child.path}
          node={child}
          level={level}
          expandedPaths={expandedPaths}
          onToggleExpand={onToggleExpand}
          onFileClick={onFileClick}
          onContextMenu={onContextMenu}
          actionsFor={actionsFor}
          showHidden={showHidden}
          loopId={loopId}
        />
      ))}
    </>
  );
}
