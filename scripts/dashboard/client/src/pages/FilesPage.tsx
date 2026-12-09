import { useState, useCallback, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Panel, Group, Separator } from 'react-resizable-panels';
import { ChevronLeft, Download } from 'lucide-react';
import { IconButton } from '../components/ui/IconButton';
import { Icon } from '../components/ui/Icon';
import FileTreePanel from '../components/files/FileTreePanel';
import FileViewerPanel from '../components/files/FileViewerPanel';
import FilesColumnView from '../components/files/FilesColumnView';
import FilesViewSwitch, { type FilesViewMode } from '../components/files/FilesViewSwitch';
import { useOpenFiles } from '../hooks/useOpenFiles';
import { useIsMobile } from '../hooks/useIsMobile';

const DEFAULT_LAYOUT = {
  'file-tree': 25,
  'file-viewer': 75,
};

const VIEW_KEY = 'files.viewMode';
function loadViewMode(): FilesViewMode {
  return localStorage.getItem(VIEW_KEY) === 'columns' ? 'columns' : 'tree';
}

function basename(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

export default function FilesPage() {
  const openFilesState = useOpenFiles();
  const isMobile = useIsMobile();
  const [view, setViewState] = useState<FilesViewMode>(loadViewMode);
  const [searchParams] = useSearchParams();
  const openFile = openFilesState.openFile;

  const setView = useCallback((next: FilesViewMode) => {
    setViewState(next);
    try { localStorage.setItem(VIEW_KEY, next); } catch { /* ignore */ }
  }, []);

  // Open a file requested via ?path= (e.g. from a favorite). Guard so each
  // distinct path opens once, avoiding a set-state-in-effect loop.
  const lastOpenedPath = useRef<string | null>(null);
  useEffect(() => {
    const path = searchParams.get('path');
    if (!path || lastOpenedPath.current === path) return;
    lastOpenedPath.current = path;
    openFile({ path, name: basename(path) });
    /* eslint-disable react-hooks/set-state-in-effect */
    setView('tree');
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [searchParams, openFile, setView]);

  // The reveal button lives in FileTreePanel's own toolbar, which serves both
  // this page and the workspace rail -- putting a second one here would double
  // it in tree view. The columns view therefore has none yet.
  const viewSwitch = <FilesViewSwitch view={view} onChange={setView} compact={isMobile} />;

  // /files is a FULL-BLEED route (Layout): the shell gives it the space under
  // the header and above the tab bar, and every view fills it with flex. The
  // old `h-[calc(100dvh-6rem)]` guessed the chrome and forgot the tab bar, so
  // the page ran 44-48px past the window below lg (CODE-07).

  // --- Columns (Finder-style) view: full area, adapts to mobile itself ---
  if (view === 'columns') {
    return (
      <div className="flex-1 min-h-0 flex flex-col">
        <FilesColumnView
          toolbarExtra={viewSwitch}
          onOpenInEditor={(file) => { openFilesState.openFile(file); setView('tree'); }}
        />
      </div>
    );
  }

  // --- Tree view (default) ---
  const hasActiveFile = openFilesState.activeFile !== null;
  const mobileDownloadUrl = openFilesState.activeFilePath
    ? `/api/files/download?path=${encodeURIComponent(openFilesState.activeFilePath)}`
    : null;

  const handleMobileBack = () => {
    if (openFilesState.activeFilePath) {
      openFilesState.closeFile(openFilesState.activeFilePath);
    }
  };

  if (isMobile) {
    return (
      <div className="flex-1 min-h-0 flex flex-col">
        {hasActiveFile ? (
          <div className="flex-1 min-h-0 flex flex-col">
            <div className="h-10 coarse:h-12 flex items-center gap-2 px-3 coarse:px-1 border-b border-line shrink-0">
              <IconButton icon={ChevronLeft} label="Back to file tree" onClick={handleMobileBack} className="shrink-0" />
              <span className="flex-1 min-w-0 text-cap text-fg-2 truncate" title={openFilesState.activeFilePath ?? undefined}>{openFilesState.activeFilePath}</span>
              {mobileDownloadUrl && (
                <a
                  href={mobileDownloadUrl}
                  download
                  className="relative before:absolute before:content-[''] before:-inset-px shrink-0 inline-flex items-center justify-center w-8 h-8 coarse:min-w-11 coarse:min-h-11 rounded-md text-fg-muted hover:text-fg hover:bg-surface-2 transition-press active:scale-[0.97]"
                  aria-label="Download active file"
                  title="Download"
                >
                  <Icon icon={Download} />
                </a>
              )}
            </div>
            <div className="flex-1 min-h-0">
              <FileViewerPanel
                openFiles={openFilesState.openFiles}
                activeFile={openFilesState.activeFile}
                activeFilePath={openFilesState.activeFilePath}
                closeFile={openFilesState.closeFile}
                updateFile={openFilesState.updateFile}
                setActiveFile={openFilesState.setActiveFile}
              />
            </div>
          </div>
        ) : (
          <div className="flex-1 min-h-0">
            <FileTreePanel onFileOpen={openFilesState.openFile} toolbarExtra={viewSwitch} />
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <Group orientation="horizontal" defaultLayout={DEFAULT_LAYOUT}>
        <Panel id="file-tree" minSize="15%" maxSize="45%">
          <FileTreePanel onFileOpen={openFilesState.openFile} toolbarExtra={viewSwitch} />
        </Panel>

        <Separator
          className="w-[3px] bg-line hover:bg-line-strong transition-colors"
        />

        <Panel id="file-viewer" minSize="40%">
          <FileViewerPanel
            openFiles={openFilesState.openFiles}
            activeFile={openFilesState.activeFile}
            activeFilePath={openFilesState.activeFilePath}
            closeFile={openFilesState.closeFile}
            updateFile={openFilesState.updateFile}
            setActiveFile={openFilesState.setActiveFile}
          />
        </Panel>
      </Group>
    </div>
  );
}
