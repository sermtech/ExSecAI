/**
 * AutomationError -- the one error type the automation service modules throw.
 *
 * Its own file so `automation-service.js`, `automation-arming.js` and
 * `automation-files.js` can all throw it without importing each other in a circle.
 * `automation-service.js` re-exports it, so `import { AutomationError } from
 * '.../automation-service.js'` (the routes, the tests) keeps working.
 */

import { ServiceError } from '../../../core/service-error.js';

export class AutomationError extends ServiceError {
  constructor(message, status = 400) {
    super(message, status);
    this.name = 'AutomationError';
  }

  /**
   * The graph's current state, attached to a 409 from a conditional write so the
   * canvas can offer "discard mine, reload" without a second round trip. The
   * same arrangement as `FileError.current`.
   * @type {object | undefined}
   */
  current;

  /**
   * What a refused `bodies.ts` save found, attached to its 422:
   * `[{kind: 'type'|'load', line, column, message}]`.
   * @type {object[] | undefined}
   */
  problems;
}
