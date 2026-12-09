/**
 * CouncilError -- service-layer error for the council feature. Routes translate
 * `instanceof ServiceError` into the right HTTP status via handleServiceError.
 */
import { ServiceError } from '../../../../core/service-error.js';

export class CouncilError extends ServiceError {}
