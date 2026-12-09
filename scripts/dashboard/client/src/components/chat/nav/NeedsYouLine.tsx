import { Link } from 'react-router-dom';
import { useNeedsYou } from '../../home/useNeedsYou';

/**
 * One line at the top of the panel's list while the Needs me chip is ON: the chip counts unread
 * chats, Home's "Needs you" counts tasks, threads and automations, and the owner saw "0" next to
 * "10". The number is Home's (`useNeedsYou`); hidden at 0 and while its sources are not loaded.
 */
export default function NeedsYouLine() {
  const { count, state } = useNeedsYou();
  if (state !== 'ready' || count === 0) return null;
  return (
    <p className="mx-1 mb-2 flex flex-wrap items-center gap-x-2 rounded-md bg-surface-2 px-2 py-1.5 text-cap text-fg-2">
      <span>{count === 1 ? '1 task or thread needs you' : `${count} tasks and threads need you`}</span>
      <span aria-hidden="true">--</span>
      <Link
        to="/bench"
        className="inline-flex items-center coarse:min-h-11 underline hover:text-fg rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
      >
        Open the bench
      </Link>
    </p>
  );
}
