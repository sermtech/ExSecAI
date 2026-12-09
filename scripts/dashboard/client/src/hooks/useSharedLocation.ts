import { useContext } from 'react';
import { LocationContext } from '../contexts/location-context-value';
import type { LocationSharing } from './useLocationSharing';

/**
 * The ONE location state, from `LocationProvider`.
 *
 * Fail fast: calling `useLocationSharing()` directly is what created the second
 * copy whose failures nobody rendered, so a consumer outside the provider is a
 * wiring mistake rather than a case to degrade around.
 */
export function useSharedLocation(): LocationSharing {
  const location = useContext(LocationContext);
  if (!location) {
    throw new Error('useSharedLocation must be used within LocationProvider');
  }
  return location;
}
