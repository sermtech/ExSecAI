import { ApiError } from '../../lib/api/base';

/** The server's own message for a refusal (`{ error }`), else the error text; undefined when there is no error. */
export function refusalText(err: unknown): string | undefined {
  if (!err) return undefined;
  if (err instanceof ApiError && typeof err.body?.error === 'string') return err.body.error;
  return err instanceof Error ? err.message : String(err);
}
