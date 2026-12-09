// Pure frame -> slide extraction for the presenter. Excalidraw "frames" are the
// slide unit: elements with type === 'frame'. We project only the fields we rely
// on (version-tolerant) and order them for presentation.

export interface FrameSlide {
  id: string;
  name: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface RawFrame {
  id: string;
  type: string;
  name?: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  isDeleted?: boolean;
}

function isFrame(e: unknown): e is RawFrame {
  const el = e as RawFrame | null;
  return !!el && typeof el === 'object' && el.type === 'frame' && !el.isDeleted;
}

// Named frames first (natural, numeric-aware compare so "2" < "10"); unnamed
// frames after, ordered by y then x. Names give authors explicit slide order;
// position is the fallback.
function compareSlides(a: FrameSlide, b: FrameSlide): number {
  if (a.name && b.name) {
    const c = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    return c || a.y - b.y || a.x - b.x;
  }
  if (a.name && !b.name) return -1;
  if (!a.name && b.name) return 1;
  return a.y - b.y || a.x - b.x;
}

export function listFrames(elements: readonly unknown[] | undefined): FrameSlide[] {
  return (elements ?? [])
    .filter(isFrame)
    .map((f) => ({ id: f.id, name: f.name || null, x: f.x, y: f.y, width: f.width, height: f.height }))
    .sort(compareSlides);
}
