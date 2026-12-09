/**
 * Shared route error-handling helpers to reduce boilerplate.
 */
import { ServiceError } from '../../../core/service-error.js';

/**
 * Handle a service-layer error by translating ServiceError subclasses
 * into proper HTTP responses. Re-throws unknown errors so the outer
 * withErrorHandler catches them as 500.
 * @param {import('express').Response} res
 * @param {Error} err
 */
export function handleServiceError(res, err) {
  if (err instanceof ServiceError) {
    const body = { error: err.message };
    // A 409 from a conditional file write (`FileError.current`) carries the
    // file's current state, so the client can offer it without a second read.
    const { current } = /** @type {{ current?: unknown }} */ (err);
    if (current !== undefined) body.current = current;
    return res.status(err.status).json(body);
  }
  throw err;
}

/**
 * Send a 404 response.
 * @param {import('express').Response} res
 * @param {string} resource - e.g. 'Task', 'Agent', 'Skill'
 */
export function notFound(res, resource) {
  return res.status(404).json({ error: `${resource} not found` });
}

/**
 * Send a 500 response with a consistent message.
 * @param {import('express').Response} res
 * @param {string} action - e.g. 'list agents', 'read skill'
 * @param {Error} [err] - optional error for server-side logging
 */
export function serverError(res, action, err) {
  if (err) console.error(`[Route] Failed to ${action}:`, err.message);
  return res.status(500).json({ error: `Failed to ${action}` });
}

/**
 * Wrap an async/sync route handler with automatic 500 error handling.
 * Eliminates try/catch boilerplate in every route.
 *
 * @param {string} action - description for error message, e.g. 'list tasks'
 * @param {(req: import('express').Request, res: import('express').Response, next: import('express').NextFunction) => any} fn
 * @returns {import('express').RequestHandler}
 */
export function withErrorHandler(action, fn) {
  return async (req, res, next) => {
    try {
      await fn(req, res, next);
    } catch (err) {
      serverError(res, action, err);
    }
  };
}
