import { X, Maximize2, Minimize2, AppWindow, PanelRight } from 'lucide-react';
import type { PanelMode } from '../../hooks/usePanelLayout';

export interface WindowControlsProps {
  panelMode: PanelMode;
  onToggleFullscreen: () => void;
  onToggleMode: () => void;
  onClose: () => void;
}

const WINDOW_BTN = 'touch-compact shrink-0 grid place-items-center w-8 h-8 rounded-md text-fg-2 hover:text-fg hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]';

/**
 * THE PANEL'S WINDOW CONTROLS, one definition (calm D11): Float / Dock, Full
 * screen / Restore, Close -- in the mock's order. Docked and floating draw them
 * at the end of the chat's ONE header row; full screen draws them at the end of
 * its tab strip (ChatTabs). Desktop only: a phone's sheet has its own Close.
 */
export default function WindowControls({ panelMode, onToggleFullscreen, onToggleMode, onClose }: WindowControlsProps) {
  const fullscreen = panelMode === 'fullscreen';
  return (
    <div className="shrink-0 flex items-center">
      {!fullscreen && (
        <button
          type="button"
          onClick={onToggleMode}
          aria-label={panelMode === 'docked' ? 'Float panel' : 'Dock panel'}
          title={panelMode === 'docked' ? 'Float panel' : 'Dock panel'}
          className={WINDOW_BTN}
        >
          {panelMode === 'docked' ? <AppWindow className="w-4 h-4" /> : <PanelRight className="w-4 h-4" />}
        </button>
      )}
      <button
        type="button"
        onClick={onToggleFullscreen}
        aria-label={fullscreen ? 'Restore panel' : 'Maximize panel'}
        title={fullscreen ? 'Restore panel' : 'Full screen'}
        className={WINDOW_BTN}
      >
        {fullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
      </button>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close panel"
        title="Close chat (Ctrl+J)"
        className={WINDOW_BTN}
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
