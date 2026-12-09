import { useState, useEffect, useCallback } from 'react';

/**
 * Horizontal scrolling for the /projects board: drag on empty space, a
 * vertical wheel pans sideways, and arrow visibility for the md+ buttons.
 *
 * `scrollRef` is a CALLBACK ref and the effect is keyed on the element. It was
 * a ref object read in a mount-only effect, but the board renders only after
 * the projects load, so at mount it was null and neither the arrows nor the
 * wheel ever worked (TASKS-40).
 */
export function useBoardScroll() {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const scrollRef = useCallback((node: HTMLDivElement | null) => setEl(node), []);

  const scrollBy = useCallback((delta: number) => {
    el?.scrollBy({ left: delta, behavior: 'smooth' });
  }, [el]);

  useEffect(() => {
    if (!el) return;
    const updateArrows = () => {
      setCanScrollLeft(el.scrollLeft > 0);
      setCanScrollRight(el.scrollLeft < el.scrollWidth - el.clientWidth - 1);
    };
    updateArrows();
    el.addEventListener('scroll', updateArrows);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateArrows);
    ro?.observe(el);

    // A vertical wheel pans the board, except over a column whose own task
    // list can scroll: that wheel belongs to the list.
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const inner = (e.target as HTMLElement).closest<HTMLElement>('.overflow-y-auto');
      if (inner && inner !== el && inner.scrollHeight > inner.clientHeight) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
      updateArrows();
    };
    el.addEventListener('wheel', onWheel, { passive: false });

    let isDragging = false;
    let startX = 0;
    let startScrollLeft = 0;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest('[draggable="true"]') || target.closest('button') || target.closest('a')) return;
      isDragging = true;
      startX = e.pageX;
      startScrollLeft = el.scrollLeft;
      el.style.cursor = 'grabbing';
      el.style.userSelect = 'none';
    };
    const onMouseMove = (e: MouseEvent) => {
      if (!isDragging) return;
      el.scrollLeft = startScrollLeft - (e.pageX - startX);
    };
    const onMouseUp = () => {
      if (!isDragging) return;
      isDragging = false;
      el.style.cursor = '';
      el.style.userSelect = '';
    };
    el.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);

    return () => {
      el.removeEventListener('scroll', updateArrows);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      ro?.disconnect();
    };
  }, [el]);

  return { scrollRef, canScrollLeft, canScrollRight, scrollBy };
}
