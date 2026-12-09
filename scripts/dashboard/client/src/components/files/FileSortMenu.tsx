import { ArrowUpDown, ArrowUp, ArrowDown, Check } from 'lucide-react';
import { DropdownMenu } from '../DropdownMenu';
import { SORT_LABELS, type FileSort, type SortKey } from './file-utils';

const KEYS: SortKey[] = ['name', 'modified', 'size', 'type'];
const ITEM = 'w-full flex items-center gap-2 px-3 py-1.5 text-body text-fg hover:bg-surface-2 transition-colors active:scale-[0.97]';

interface FileSortMenuProps {
  sort: FileSort;
  onChange: (sort: FileSort) => void;
  triggerClassName?: string;
}

/** Dropdown to choose the file sort key + direction (portal-based, never clipped). */
export default function FileSortMenu({ sort, onChange, triggerClassName }: FileSortMenuProps) {
  return (
    <DropdownMenu
      panelClassName="w-48"
      trigger={
        <button type="button" className={triggerClassName} title={`Sort by ${SORT_LABELS[sort.key].toLowerCase()}`} aria-label="Sort files">
          <ArrowUpDown className="w-4 h-4" />
        </button>
      }
    >
      {(close) => (
        <>
          {KEYS.map((key) => (
            <button
              key={key}
              type="button"
              className={ITEM}
              onClick={() => { onChange({ key, dir: sort.key === key ? sort.dir : 'asc' }); close(); }}
            >
              <span className="w-4 shrink-0">
                {sort.key === key && <Check className="w-3.5 h-3.5 text-fg" />}
              </span>
              {SORT_LABELS[key]}
            </button>
          ))}
          <div className="h-px bg-line my-1" />
          <button type="button" className={ITEM} onClick={() => { onChange({ ...sort, dir: 'asc' }); close(); }}>
            <span className="w-4 shrink-0">{sort.dir === 'asc' && <Check className="w-3.5 h-3.5 text-fg" />}</span>
            <ArrowUp className="w-3.5 h-3.5" /> Ascending
          </button>
          <button type="button" className={ITEM} onClick={() => { onChange({ ...sort, dir: 'desc' }); close(); }}>
            <span className="w-4 shrink-0">{sort.dir === 'desc' && <Check className="w-3.5 h-3.5 text-fg" />}</span>
            <ArrowDown className="w-3.5 h-3.5" /> Descending
          </button>
        </>
      )}
    </DropdownMenu>
  );
}
