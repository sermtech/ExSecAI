import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  fetchWorkflowContext,
  uploadWorkflowContext,
  deleteWorkflowContext,
} from '../lib/api';
import { formatSize } from '../components/files/file-utils';
import { useToast } from './useToast';

// Query key prefix. Branch is the third segment, so invalidating the prefix
// refreshes the workflow root list and every branch list at once.
const CONTEXT_KEY = 'workflow-context';

// --- Pure helpers ----------------------------------------------------------

/**
 * Human-readable byte count for a context file listing.
 *
 * The formatting itself is the file browser's `formatSize`, so the two surfaces
 * cannot render the same file's size differently. Only the guard is local: a
 * listing entry always carries a real size, so a non-finite or negative one is
 * a bug to surface rather than the '--' `formatSize` shows for an absent size.
 */
export function formatContextSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    throw new Error(`formatContextSize: ${bytes} is not a byte count`);
  }
  return formatSize(bytes);
}

/** Success toast wording for an upload the server accepted. */
export function uploadedSummary(count: number): string {
  if (count < 1) throw new Error('uploadedSummary: the server reported no files uploaded');
  return `Uploaded ${count} file${count === 1 ? '' : 's'}`;
}

/**
 * `fetchJSON` throws `Error('<status>: <body>')` and the routes answer with a
 * JSON `{error}` body, so unwrap that one shape for the toast. Anything else is
 * shown verbatim rather than hidden.
 */
export function serverErrorMessage(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const match = /^\d{3}: (\{.*\})$/s.exec(err.message);
  if (!match) return err.message;
  const parsed: unknown = JSON.parse(match[1]);
  if (parsed && typeof parsed === 'object' && typeof (parsed as { error?: unknown }).error === 'string') {
    return (parsed as { error: string }).error;
  }
  return err.message;
}

// --- Hooks -----------------------------------------------------------------

export function useWorkflowContext(id: string, branch?: string) {
  return useQuery({
    queryKey: [CONTEXT_KEY, id, branch ?? ''],
    queryFn: () => fetchWorkflowContext(id, branch),
    enabled: !!id,
  });
}

export function useUploadWorkflowContext() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn: ({ id, files, branch }: { id: string; files: File[]; branch?: string }) =>
      uploadWorkflowContext(id, files, branch),
    onSuccess: (data, variables) => {
      qc.invalidateQueries({ queryKey: [CONTEXT_KEY, variables.id] });
      showToast('success', uploadedSummary(data.uploaded.length));
    },
    onError: (error: Error) => {
      showToast('error', serverErrorMessage(error));
    },
  });
}

export function useDeleteWorkflowContext() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn: ({ id, path, branch }: { id: string; path: string; branch?: string }) =>
      deleteWorkflowContext(id, path, branch),
    onSuccess: (_data, variables) => {
      qc.invalidateQueries({ queryKey: [CONTEXT_KEY, variables.id] });
      showToast('info', `Deleted ${variables.path}`);
    },
    onError: (error: Error) => {
      showToast('error', serverErrorMessage(error));
    },
  });
}
