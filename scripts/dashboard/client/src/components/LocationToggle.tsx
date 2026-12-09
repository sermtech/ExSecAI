import { useSharedLocation } from '../hooks/useSharedLocation';
import { GEO_FAILURE_TEXT, describeAccuracy } from '../lib/geolocation';

/**
 * The location switch's STATE, in one place.
 *
 * Three states, not two, because "on" and "on but the browser will not give us a
 * position" look identical from the outside and lead to completely different
 * actions. The unavailable state says WHY -- most often that the app is being
 * viewed over plain http, where the Geolocation API is not merely refused but
 * absent, which otherwise reads as the feature being broken.
 *
 * Until the calm redesign (2026-10-27) this file rendered a header chip ("Location
 * ON / OFF / !"). The chip is gone: the status island (`shell/StatusIsland.tsx`)
 * draws the switch as a panel row and puts an orange crossed-out pin in its pill
 * (the reason on hover) when the switch is ON but not delivering. Both read THIS hook, so the pill and the row cannot
 * disagree about what "on" means.
 *
 * It reads the SHARED state, not a private copy: the switch reports the outcome
 * the send path actually got.
 */
export function useLocationSwitch() {
  const { enabled, availability, failure, reading, isPending, toggle } = useSharedLocation();

  const blocked = availability !== 'ok';
  const problem = blocked ? availability : failure;
  // ON but not delivering: the switch is on and something is stopping it.
  const degraded = enabled && !!problem;

  const detail = (() => {
    if (degraded) return `On, but not working -- ${GEO_FAILURE_TEXT[problem!]}`;
    if (blocked) return `Unavailable -- ${GEO_FAILURE_TEXT[availability]}`;
    if (enabled) return `Shared with every message (${describeAccuracy(reading)})`;
    return 'Off -- turn on to share your position with the agent';
  })();

  // Still switchable when blocked: switching it off is the one useful action.
  return { enabled, degraded, blocked, detail, isPending, toggle };
}
