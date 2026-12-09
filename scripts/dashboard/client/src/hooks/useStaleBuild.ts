/**
 * True when the server serves a newer client bundle than the one in this tab.
 *
 * Rides the app's ONE stream connection (the `build` topic), so a reconnect
 * after a server restart and a rebuild while connected both re-check it. Under
 * the Vite dev server it subscribes to nothing: dev reloads itself, and `dist/`
 * may hold an old build or none at all. Mounted once, in Layout.
 */
import { useSSESnapshot } from './useSSESnapshot';
import { STREAM_TOPICS } from '../lib/stream-topics';
import { CLIENT_BUILD_ID, DEV_BUILD_ID, isStaleBuild } from '../lib/build-id';

export function useStaleBuild(): boolean {
  const topic = CLIENT_BUILD_ID === DEV_BUILD_ID ? null : STREAM_TOPICS.build;
  const { data } = useSSESnapshot<{ buildId: string }>(topic);
  return isStaleBuild(CLIENT_BUILD_ID, data?.buildId);
}
