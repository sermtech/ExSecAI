import { useDomainMutation } from './useDomainMutation';
import { uploadFiles, uploadWorkspaceFiles, type UploadResult } from '../lib/api';
import { getParentPath } from '../components/files/file-utils';

/**
 * Destination named in the toast. Taken from the paths the SERVER reports
 * saving, not from what we asked for, so a collision-renamed or normalised
 * destination is reported as it actually landed.
 */
function savedDirLabel(result: UploadResult): string {
  const first = result.saved[0];
  if (!first) return 'root';
  return getParentPath(first.path) || 'root';
}

/**
 * Upload files into a target directory; toasts + invalidates the file tree.
 *
 * With no `workspaceId` this is the project-global route (`/api/files/upload`,
 * unchanged); with one it targets that workspace's own directory
 * (`/api/workspaces/:id/files/upload`), the same split `useFileTree` makes.
 */
export function useFileUpload(workspaceId?: string) {
  return useDomainMutation<{ dir: string; files: File[] }, UploadResult>(
    ({ dir, files }) => (workspaceId
      ? uploadWorkspaceFiles(workspaceId, dir, files)
      : uploadFiles(dir, files)),
    {
      invalidate: [['fileTree']],
      successMsg: (r) => `Uploaded ${r.saved.length} file${r.saved.length === 1 ? '' : 's'} to ${savedDirLabel(r)}`,
      errorMsg: 'Upload failed',
    },
  );
}
