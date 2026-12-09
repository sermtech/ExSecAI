import { useState, useCallback, useRef } from 'react';
import { useCreateFile, useRenameFile, useDeleteFile } from '../../hooks/useFileTree';
import { getParentPath } from './file-utils';
import type { FileActionDialogState } from './FileActionDialog';

type DialogRequest = Omit<FileActionDialogState, 'nonce'>;

/**
 * Shared file CRUD actions (new file / new folder / rename / delete) driving a
 * themed prompt/confirm dialog. Used by both the tree explorer and the column
 * view so the dialogs and mutation wiring stay identical. Render the returned
 * `dialog` with <FileActionDialog> and clear it via `closeDialog`.
 */
export function useFileActions(workspaceId?: string) {
  const [dialog, setDialog] = useState<FileActionDialogState | null>(null);
  const nonceRef = useRef(0);
  const open = useCallback((req: DialogRequest) => {
    nonceRef.current += 1;
    setDialog({ ...req, nonce: nonceRef.current });
  }, []);
  const createMutation = useCreateFile(workspaceId);
  const renameMutation = useRenameFile(workspaceId);
  const deleteMutation = useDeleteFile(workspaceId);

  const requestNewFile = useCallback((basePath: string) => {
    open({
      kind: 'prompt', title: 'New file', confirmLabel: 'Create', placeholder: 'name.ext',
      onConfirm: (name) => createMutation.mutate({ path: basePath ? basePath + '/' + name : name, type: 'file' }),
    });
  }, [createMutation, open]);

  const requestNewFolder = useCallback((basePath: string) => {
    open({
      kind: 'prompt', title: 'New folder', confirmLabel: 'Create', placeholder: 'folder-name',
      onConfirm: (name) => createMutation.mutate({ path: basePath ? basePath + '/' + name : name, type: 'directory' }),
    });
  }, [createMutation, open]);

  const requestRename = useCallback((node: { path: string; name: string }) => {
    open({
      kind: 'prompt', title: 'Rename', confirmLabel: 'Rename', initialValue: node.name,
      onConfirm: (newName) => {
        if (newName === node.name) return;
        const parentPath = getParentPath(node.path);
        renameMutation.mutate({ oldPath: node.path, newPath: parentPath ? parentPath + '/' + newName : newName });
      },
    });
  }, [renameMutation, open]);

  const requestDelete = useCallback((node: { path: string; name: string; type?: 'file' | 'directory' }) => {
    const noun = node.type === 'directory' ? 'folder' : 'file';
    open({
      kind: 'confirm', title: `Delete ${noun}`,
      message: `Delete "${node.name}"? This cannot be undone.`,
      confirmLabel: `Delete ${noun}`, danger: true,
      onConfirm: () => deleteMutation.mutate({ path: node.path }),
    });
  }, [deleteMutation, open]);

  const closeDialog = useCallback(() => setDialog(null), []);

  return { dialog, closeDialog, requestNewFile, requestNewFolder, requestRename, requestDelete };
}
