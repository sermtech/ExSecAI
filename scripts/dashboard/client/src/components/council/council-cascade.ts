import type { CouncilBackend, CouncilLevelBackend } from '../../lib/types';

/**
 * Client mirror of the server's council cascade
 * (server/lib/council/council-sessions.js resolveBackend + resolveModel):
 *
 *   harness: seat.backend ?? council.backend ?? 'pi'
 *   model:   seat.model   ?? council.model   ?? settings.default_model ?? harness default
 *
 * Kept pure so the dashboard can always name the model that is actually
 * deciding, and the tier it came from, instead of showing a bare "default".
 */

export type BackendOrigin = 'seat' | 'council' | 'default';
export type ModelOrigin = 'seat' | 'council' | 'settings' | 'harness';

export interface ResolvedBackend { value: CouncilBackend; origin: BackendOrigin }
export interface ResolvedModel { value: string | null; origin: ModelOrigin }

/**
 * An ABSENT seat backend (undefined) means 'pi' -- the historical seat default
 * the server still applies -- while an EXPLICIT null means inherit.
 */
export function resolveSeatBackend(
  seatBackend: CouncilBackend | null | undefined,
  councilBackend: CouncilLevelBackend | null | undefined,
): ResolvedBackend {
  if (seatBackend === undefined) return { value: 'pi', origin: 'seat' };
  if (seatBackend !== null) return { value: seatBackend, origin: 'seat' };
  if (councilBackend) return { value: councilBackend, origin: 'council' };
  return { value: 'pi', origin: 'default' };
}

export function resolveCouncilBackend(
  councilBackend: CouncilLevelBackend | null | undefined,
): ResolvedBackend {
  return councilBackend ? { value: councilBackend, origin: 'council' } : { value: 'pi', origin: 'default' };
}

export function resolveSeatModel(
  seatModel: string | null | undefined,
  councilModel: string | null | undefined,
  settingsDefault: string | null | undefined,
): ResolvedModel {
  if (seatModel) return { value: seatModel, origin: 'seat' };
  if (councilModel) return { value: councilModel, origin: 'council' };
  if (settingsDefault) return { value: settingsDefault, origin: 'settings' };
  return { value: null, origin: 'harness' };
}

/** The council header's own view: the seat tier does not apply. */
export function resolveCouncilModel(
  councilModel: string | null | undefined,
  settingsDefault: string | null | undefined,
): ResolvedModel {
  return resolveSeatModel(null, councilModel, settingsDefault);
}

export function backendLabel(b: CouncilBackend): string {
  return b === 'pi' ? 'Pi' : 'Claude Code';
}

/** 'zen_bridge/deepseek-v4-flash-free' -> 'deepseek-v4-flash-free'. */
export function shortModelName(spec: string): string {
  const tail = spec.split('/').pop();
  return tail ? tail : spec;
}

const ORIGIN_WORD: Record<ModelOrigin | BackendOrigin, string> = {
  seat: 'this seat',
  council: 'council',
  settings: 'Settings default',
  harness: 'harness',
  default: 'default',
};

/** Always names a model and its tier; never a bare "default". */
export function describeModel(r: ResolvedModel): string {
  if (r.value === null) return 'harness default (no model set in Settings)';
  return `${shortModelName(r.value)} (${ORIGIN_WORD[r.origin]})`;
}

export function describeBackend(r: ResolvedBackend): string {
  return `${backendLabel(r.value)} (${ORIGIN_WORD[r.origin]})`;
}
