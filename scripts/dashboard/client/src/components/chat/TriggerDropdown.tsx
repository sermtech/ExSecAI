import { useState, useEffect, useLayoutEffect, useRef, useCallback, forwardRef, useImperativeHandle } from 'react';
import { createPortal } from 'react-dom';
import {
  MessageSquare,
  Users,
  Zap,
  RotateCcw,
  HelpCircle,
  FileText,
} from 'lucide-react';
import type { DropdownItem } from '../../lib/slash-mentions';

const ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  MessageSquare,
  Users,
  Zap,
  RotateCcw,
  HelpCircle,
  FileText,
};

const MAX_VISIBLE = 12;

export interface TriggerDropdownHandle {
  handleKeyDown(e: React.KeyboardEvent): boolean;
}

interface TriggerDropdownProps {
  items: DropdownItem[];
  onSelect: (item: DropdownItem) => void;
  onDismiss: () => void;
  visible: boolean;
  anchorRef: React.RefObject<HTMLElement | null>;
}

const TriggerDropdown = forwardRef<TriggerDropdownHandle, TriggerDropdownProps>(
  function TriggerDropdown({ items, onSelect, onDismiss, visible, anchorRef }, ref) {
    const [selectedIndex, setSelectedIndex] = useState(0);
    const listRef = useRef<HTMLDivElement>(null);

    // Reset selection when items change
    /* eslint-disable-next-line react-hooks/set-state-in-effect -- a new list starts at its first row */
    useEffect(() => { setSelectedIndex(0); }, [items]);

    // Scroll selected item into view
    useEffect(() => {
      if (!listRef.current) return;
      const el = listRef.current.children[selectedIndex] as HTMLElement | undefined;
      el?.scrollIntoView({ block: 'nearest' });
    }, [selectedIndex]);

    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent): boolean => {
        if (!visible || items.length === 0) return false;

        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSelectedIndex((prev) => (prev + 1) % items.length);
          return true;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSelectedIndex((prev) => (prev - 1 + items.length) % items.length);
          return true;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          onSelect(items[selectedIndex]);
          return true;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          onDismiss();
          return true;
        }
        return false;
      },
      [visible, items, selectedIndex, onSelect, onDismiss],
    );

    useImperativeHandle(ref, () => ({ handleKeyDown }), [handleKeyDown]);

    // The anchor's box, measured after commit and before paint (a ref may not be
    // read during render). Re-measured whenever the list opens or its items
    // change, which is every keystroke that keeps it open.
    const [rect, setRect] = useState<DOMRect | null>(null);
    /* eslint-disable react-hooks/set-state-in-effect */
    useLayoutEffect(() => {
      if (!visible) return;
      setRect(anchorRef.current ? anchorRef.current.getBoundingClientRect() : null);
    }, [visible, items, anchorRef]);
    /* eslint-enable react-hooks/set-state-in-effect */

    if (!visible || items.length === 0 || !rect) return null;

    const style: React.CSSProperties = {
      position: 'fixed',
      left: rect.left,
      bottom: window.innerHeight - rect.top + 4,
      width: Math.max(rect.width, 280),
      maxWidth: 400,
      zIndex: 9999,
    };

    // Which rows open a group heading: a row whose group differs from the last
    // GROUPED row before it. Computed up front -- reassigning a variable inside
    // the render's map is what react-hooks/immutability refuses.
    const groupStarts = items.map((item, i) => {
      if (!item.group) return false;
      for (let j = i - 1; j >= 0; j--) if (items[j].group) return items[j].group !== item.group;
      return true;
    });

    return createPortal(
      <div
        style={style}
        className="bg-surface border border-line rounded-lg shadow-xl overflow-hidden"
      >
        <div
          ref={listRef}
          className="overflow-y-auto"
          style={{ maxHeight: MAX_VISIBLE * 40 }}
        >
          {items.map((item, idx) => {
            const IconComp = ICON_MAP[item.icon];
            const showGroup = groupStarts[idx];

            return (
              <div key={item.id}>
                {showGroup && (
                  <div className="px-3 py-1 text-cap font-semibold text-fg-muted">
                    {item.group}
                  </div>
                )}
                <button
                  className={`w-full flex items-center gap-2 px-3 py-1.5 text-left transition-press duration-100 active:scale-[0.97] ${
 idx === selectedIndex
 ? 'bg-surface-2 text-fg'
 : 'text-[var(--text-secondary)] hover:bg-[var(--nav-hover-bg)]'
 }`}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => onSelect(item)}
                >
                  {IconComp && <IconComp className="w-3.5 h-3.5 shrink-0 opacity-60" />}
                  <span className="text-body font-medium truncate">{item.label}</span>
                  <span className="text-mini text-[var(--text-tertiary)] truncate ml-auto">
                    {item.description}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
        <div className="border-t border-[var(--border-default)] px-3 py-1 flex items-center gap-3 text-micro text-[var(--text-tertiary)]">
          <span>Up/Down</span>
          <span>Enter select</span>
          <span>Esc dismiss</span>
        </div>
      </div>,
      document.body,
    );
  },
);

export default TriggerDropdown;
