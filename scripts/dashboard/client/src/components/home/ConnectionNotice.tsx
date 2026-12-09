import { CloudOff } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { useNow } from '../../hooks/useNow';
import { updatedAgo, type HomeConnection } from './home-model';

/**
 * Home's ONE word on whether its data can be trusted (calm test HOME-01 /
 * HOME-03), from `home-model.ts#homeConnection`. Nothing when live.
 *
 * - down: the server has never answered this page. A notice, and the page
 *   draws no sections, so nothing on it can read as an all-clear.
 * - stale: it answered before and the 5s status poll now fails. One quiet line
 *   with the age of what is shown; the numbers stay, marked as old.
 * - partial: the server answers but a source failed; the notice names it and
 *   that section says "Not loaded".
 */
export function ConnectionNotice({ connection }: { connection: HomeConnection }) {
  if (connection.kind === 'live') return null;
  if (connection.kind === 'stale') return <StaleLine since={connection.since} />;
  const text = connection.kind === 'down'
    ? "Can't reach the server. Retrying every few seconds."
    : `Couldn't load ${connection.failed.join(', ')}. Retrying.`;
  return (
    <p role="status" className="flex items-center gap-2 text-body text-fg-2">
      <Icon icon={CloudOff} size="sm" className="text-warn" />
      {text}
    </p>
  );
}

/** Its own component so only this line re-renders every second. */
function StaleLine({ since }: { since: number }) {
  const now = useNow(1000);
  return (
    <p className="flex items-center gap-1.5 text-cap text-fg-muted">
      <Icon icon={CloudOff} size="xs" />
      {/* The ticking age is not announced every second; the static word is. */}
      <span aria-hidden="true">{updatedAgo(now - since)} &middot; </span>
      <span role="status">reconnecting</span>
    </p>
  );
}
