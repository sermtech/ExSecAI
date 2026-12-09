import { Calendar, List, type LucideIcon } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { SEG_ITEM, SEG_TRACK, segItemState } from '../tasks/Segmented';

interface ScheduleViewToggleProps {
  viewMode: 'calendar' | 'list';
  onToggle: (mode: 'calendar' | 'list') => void;
}

const OPTIONS: Array<{ mode: 'calendar' | 'list'; label: string; icon: LucideIcon }> = [
  { mode: 'calendar', label: 'Calendar', icon: Calendar },
  { mode: 'list', label: 'List', icon: List },
];

/**
 * Calendar | List as the calm segmented control (components/tasks/Segmented):
 * neutral track, the current view lifted onto the surface, 44px on a finger.
 */
export default function ScheduleViewToggle({ viewMode, onToggle }: ScheduleViewToggleProps) {
  return (
    <div role="group" aria-label="View" className={SEG_TRACK}>
      {OPTIONS.map(({ mode, label, icon }) => {
        const on = viewMode === mode;
        return (
          <button
            key={mode}
            type="button"
            aria-pressed={on}
            onClick={() => onToggle(mode)}
            className={`${SEG_ITEM} ${segItemState(on)}`}
          >
            <Icon icon={icon} size="sm" />
            {label}
          </button>
        );
      })}
    </div>
  );
}
