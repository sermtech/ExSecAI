import { lazy, Suspense } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ImageOff } from 'lucide-react';
import { getDrawing } from '../../../lib/api/drawings';
import type { DrawingBlock, DrawingScene } from '../../../lib/types/lesson';

// Lazy so the ~14MB Excalidraw chunk loads only when a drawing actually renders.
const ExcalidrawCanvas = lazy(() => import('../draw/ExcalidrawCanvas'));

const FRAME_H = 440;

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ height: FRAME_H, borderRadius: 'var(--lv-radius)', overflow: 'hidden', border: '1px solid var(--border-default)', background: 'var(--bg-secondary)' }}>
      {children}
    </div>
  );
}

function Missing({ name }: { name: string }) {
  return (
    <div style={{ height: FRAME_H, borderRadius: 'var(--lv-radius)', border: '1px dashed var(--border-default)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8, color: 'var(--text-muted)', background: 'var(--bg-tertiary)' }}>
      <ImageOff className="w-6 h-6" />
      <div style={{ fontFamily: 'var(--lv-mono)', fontSize: 12 }}>Drawing not found: {name}</div>
      <div style={{ fontSize: 12 }}>Re-link it or open the Draw tab to restore it.</div>
    </div>
  );
}

function CanvasView({ scene }: { scene: DrawingScene | null }) {
  return (
    <Frame>
      <Suspense fallback={<div style={{ height: '100%', display: 'grid', placeItems: 'center', color: 'var(--text-muted)', fontSize: 13 }}>Loading drawing...</div>}>
        <ExcalidrawCanvas initialScene={scene} viewMode />
      </Suspense>
    </Frame>
  );
}

// Read-only render of a 'drawing' block. Link mode fetches the live workspace
// file (so agent/user edits propagate); embed mode uses the block's snapshot.
export default function LessonDrawingBlock({ block, workspaceId }: { block: DrawingBlock; workspaceId?: string }) {
  const isLink = block.mode === 'link';
  const query = useQuery({
    queryKey: ['drawing', workspaceId, block.src],
    queryFn: () => getDrawing(workspaceId as string, block.src as string),
    enabled: isLink && !!workspaceId && !!block.src,
    retry: false,
  });

  if (!isLink) return <CanvasView scene={block.state ?? null} />;
  if (!workspaceId || !block.src) return <Missing name={block.src || '(unnamed)'} />;
  if (query.isLoading) return <Frame><div style={{ height: '100%', display: 'grid', placeItems: 'center', color: 'var(--text-muted)', fontSize: 13 }}>Loading drawing...</div></Frame>;
  if (query.isError || !query.data) return <Missing name={block.src} />;
  return <CanvasView scene={query.data.scene} />;
}
