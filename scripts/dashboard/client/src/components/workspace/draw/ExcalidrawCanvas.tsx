// The ONE place the app imports @excalidraw/excalidraw. Everything else lazy-loads
// THIS module (React.lazy) so the ~14MB Excalidraw chunk never enters first paint.
// Owns: the CSS import, the self-hosted font asset path, and scene serialization.
import { Excalidraw } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import type { DrawingScene } from '../../../lib/types/lesson';
import type { ExcalidrawApi } from './scene-utils';

// Point Excalidraw at the fonts copied into public/ by the vite excalidrawAssets
// plugin (same-origin; avoids the CDN fetch our COEP header would block).
(window as unknown as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = '/excalidraw-assets/';

export interface ExcalidrawCanvasProps {
  initialScene?: DrawingScene | null;
  viewMode?: boolean;
  theme?: 'light' | 'dark';
  onApi?: (api: ExcalidrawApi) => void;
  onChange?: () => void;
}

export default function ExcalidrawCanvas({ initialScene, viewMode, theme, onApi, onChange }: ExcalidrawCanvasProps) {
  // The Excalidraw container must have non-zero dimensions or it renders blank.
  return (
    <div style={{ width: '100%', height: '100%' }}>
      <Excalidraw
        initialData={initialScene ? (initialScene as never) : null}
        viewModeEnabled={!!viewMode}
        theme={theme}
        excalidrawAPI={onApi ? ((api: unknown) => onApi(api as ExcalidrawApi)) : undefined}
        onChange={onChange}
      />
    </div>
  );
}
