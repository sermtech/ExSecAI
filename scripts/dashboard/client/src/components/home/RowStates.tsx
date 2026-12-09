import { CloudOff } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { HOME_LIST, HOME_ROW } from './home-ui';

/**
 * What a Home section draws when it does not have its data yet, so no section
 * states an empty fact ("Nothing is running") it does not know (calm test
 * HOME-01 / HOME-02). `home-model.ts#sourceState` decides which one.
 */

/** Loading: skeleton rows the height of real ones. */
export function SkeletonRows({ count = 3 }: { count?: number }) {
  return (
    <div className={HOME_LIST} aria-busy="true">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className={HOME_ROW}>
          <span className="skeleton w-4 h-4 rounded-full shrink-0" />
          <span className="flex-1 space-y-1.5"><span className="skeleton block h-3 w-3/4 rounded" /><span className="skeleton block h-2.5 w-1/3 rounded" /></span>
        </div>
      ))}
    </div>
  );
}

/** Failed with nothing loaded. The page's notice says why; the section only declines to claim anything. */
export function NotLoadedRow() {
  return (
    <div className={HOME_LIST}>
      <div className={HOME_ROW}>
        <Icon icon={CloudOff} size="sm" className="text-fg-muted" />
        <span className="text-body text-fg-muted">Not loaded</span>
      </div>
    </div>
  );
}
