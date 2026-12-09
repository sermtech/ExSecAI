import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useToast } from './useToast';

/**
 * Generic CRUD mutation factory with toast notifications and cache invalidation.
 * Replaces useLoopMutation, useCouncilMutation, and useWfMutation.
 */
export function useDomainMutation<TInput, TOutput>(
  mutationFn: (input: TInput) => Promise<TOutput>,
  options: {
    invalidate: readonly (readonly string[])[];
    successMsg: string | ((result: TOutput) => string);
    errorMsg: string;
    successType?: 'success' | 'info';
    onSuccess?: (data: TOutput, variables: TInput) => void;
    /** False when the caller shows the failure itself, somewhere that persists; a toast would repeat it. Default true. */
    errorToast?: boolean;
  },
) {
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn,
    onSuccess: (data: TOutput, variables: TInput) => {
      for (const key of options.invalidate) {
        qc.invalidateQueries({ queryKey: key });
      }
      const msg = typeof options.successMsg === 'function' ? options.successMsg(data) : options.successMsg;
      showToast(options.successType || 'success', msg);
      options.onSuccess?.(data, variables);
    },
    onError: (error: Error) => {
      if (options.errorToast !== false) showToast('error', error.message || options.errorMsg);
    },
  });
}
