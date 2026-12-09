import { useState, useEffect, useRef, type RefObject } from 'react';

/**
 * Measures actual container width via ResizeObserver and returns a column count.
 * Breakpoints: <500px = 1col, >=500px = 2col, >=900px = 3col.
 */
export function useContainerColumns<T extends HTMLElement = HTMLDivElement>(): {
  ref: RefObject<T | null>;
  columns: number;
} {
  const ref = useRef<T | null>(null);
  const [columns, setColumns] = useState(1);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      if (width >= 900) setColumns(3);
      else if (width >= 500) setColumns(2);
      else setColumns(1);
    });

    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return { ref, columns };
}
