import { ChevronDown, Plus, Check } from 'lucide-react';
import { DropdownMenu } from '../../DropdownMenu';
import type { LessonCourse } from '../../../lib/types/lesson';

// The rail-header course picker. Reuses the shared DropdownMenu (portal +
// backdrop dismiss). With no courses it degrades to a static "Lessons" label
// (the panel's empty state owns course creation); with one course it still
// renders normally -- no special-casing 1 vs N.
export interface CourseSwitcherProps {
  courses: LessonCourse[];
  activeCourseId: string | null;
  onSelect: (courseId: string) => void;
  onNewCourse: () => void;
}

const titleStyle: React.CSSProperties = {
  fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', lineHeight: 1.25,
  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
};

export default function CourseSwitcher({ courses, activeCourseId, onSelect, onNewCourse }: CourseSwitcherProps) {
  if (courses.length === 0) {
    return <div style={titleStyle}>Lessons</div>;
  }
  const active = courses.find((c) => c.id === activeCourseId) ?? courses[0];

  const itemClass = 'w-full flex items-center gap-2 px-3 py-1.5 coarse:min-h-11 text-left text-body text-fg-2 hover:bg-surface-2 hover:text-fg transition-press duration-100 active:scale-[0.97]';

  return (
    <DropdownMenu
      panelClassName="w-56"
      trigger={
        <button type="button" title="Switch course" aria-label="Switch course" className="inline-flex items-center gap-1 min-w-0 coarse:min-h-11 text-left active:opacity-70">
          <span style={titleStyle}>{active.title}</span>
          <ChevronDown className="w-3 h-3 shrink-0 text-fg-muted" />
        </button>
      }
    >
      {(close) => (
        <>
          {courses.map((c) => {
            const isActive = c.id === active.id;
            return (
              <button key={c.id} type="button" role="menuitemradio" aria-checked={isActive}
                onClick={() => { onSelect(c.id); close(); }}
                className={itemClass}>
                <Check className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-fg' : 'opacity-0'}`} />
                <span className="truncate">{c.title}</span>
              </button>
            );
          })}
          <div className="my-1 border-t border-line" />
          <button type="button" onClick={() => { close(); onNewCourse(); }} className={itemClass}>
            <Plus className="w-3.5 h-3.5 shrink-0" /><span>New course</span>
          </button>
        </>
      )}
    </DropdownMenu>
  );
}
