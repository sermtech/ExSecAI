import { Link } from 'react-router-dom';
import { LayoutList, SquareKanban } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { SEG_ITEM, SEG_TRACK, segItemState } from './Segmented';

/**
 * "List | Board": the task list (/tasks) and the projects board (/projects) are
 * two views of the same data (calm redesign IA). Each segment that is not the
 * current page is a real link, so it middle-clicks and keeps its own URL; the
 * current one carries aria-current.
 */
export function ViewSwitch({ current, full = false }: { current: 'list' | 'board'; full?: boolean }) {
  const seg = (on: boolean) => `${SEG_ITEM} ${segItemState(on)} ${full ? 'flex-1' : ''}`;
  const list = <><Icon icon={LayoutList} size="sm" />List</>;
  const board = <><Icon icon={SquareKanban} size="sm" />Board</>;
  return (
    <div role="group" aria-label="Tasks view" className={`${SEG_TRACK} ${full ? 'flex w-full' : ''}`}>
      {current === 'list'
        ? <span aria-current="page" className={seg(true)}>{list}</span>
        : <Link to="/tasks" className={seg(false)}>{list}</Link>}
      {current === 'board'
        ? <span aria-current="page" className={seg(true)}>{board}</span>
        : <Link to="/projects" className={seg(false)}>{board}</Link>}
    </div>
  );
}
