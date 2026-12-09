/**
 * Base error class for service-layer domain errors.
 * Subclasses (TaskError, CouncilError, etc.) extend this with empty bodies.
 * Routes use `instanceof ServiceError` for unified error handling.
 */
export class ServiceError extends Error {
  constructor(message, status = 500) {
    super(message);
    this.name = this.constructor.name;
    this.status = status;
  }
}
