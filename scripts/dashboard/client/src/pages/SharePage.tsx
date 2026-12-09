/**
 * SharePage -- what the person BEING HELPED sees.
 *
 * Deliberately not LiveAssistPage, which is 44 KB and is the helper's view: the
 * transcript, the cards, the session controls. Someone who has been handed a
 * link to get help with what is on their screen needs four things -- pick a
 * source, see that it is working, say something, stop.
 *
 * Standalone, outside the app shell. A student following a link should not land
 * in a dashboard with a sidebar full of someone else's tasks.
 */
import { useCallback, useState } from 'react';
import { Monitor, Camera, Square, AlertTriangle, Copy, Share2 } from 'lucide-react';
import { Button } from '../components/ui/Button';
import { useScreenShare, type ShareSource } from '../hooks/useScreenShare';
import { useLiveAssistSocket } from '../hooks/useLiveAssistSocket';
import type { ShareMode } from '../lib/frame-capture';

const MODES: { id: ShareMode; label: string; help: string }[] = [
  { id: 'proactive', label: 'Watch and help', help: 'Speaks up when the screen changes in a way worth mentioning.' },
  { id: 'on-ask', label: 'Only when I ask', help: 'Holds frames on this device and sends them only when you speak.' },
  { id: 'off', label: 'Do not look', help: 'Voice only. Nothing from the screen is sent.' },
];

/**
 * A browser can share a SCREEN only on a computer (see the note at the bottom),
 * so on a finger, or where `getDisplayMedia` is missing, the camera leads.
 */
function cameraLeads(): boolean {
  return window.matchMedia('(pointer: coarse)').matches || typeof navigator.mediaDevices?.getDisplayMedia !== 'function';
}

export default function SharePage() {
  const [mode, setMode] = useState<ShareMode>('proactive');
  const [cameraFirst] = useState(cameraLeads);
  const { isConnected, sendScreenFrame, stopShare } = useLiveAssistSocket();

  const share = useScreenShare({ onFrame: sendScreenFrame, mode });

  const startShare = useCallback((source: ShareSource) => { void share.start(source); }, [share]);

  const endShare = useCallback(() => {
    share.stop();
    // Tell the server too: frames it is still holding describe a screen the
    // person has stopped showing us.
    stopShare();
  }, [share, stopShare]);

  return (
    <div className="min-h-screen bg-[var(--bg-primary)] text-[var(--text-primary)] flex flex-col items-center px-4 py-10 gap-8">
      <header className="text-center max-w-md">
        <h1 className="text-2xl font-semibold">Show me what you are stuck on</h1>
        <p className="mt-2 text-sm opacity-70">
          Share your screen, or point your phone camera at it, and talk. Nothing is recorded to disk.
        </p>
      </header>

      {!share.active ? (
        <div className="flex flex-col sm:flex-row gap-3 w-full max-w-md">
          {(() => {
          const screenButton = (
          <button
            key="screen"
            type="button"
            onClick={() => startShare('screen')}
            className="flex-1 flex items-center justify-center gap-2 rounded-lg border border-[var(--border-default)] px-4 py-4 hover:bg-[var(--nav-hover-bg)] transition-transform duration-100 active:scale-[0.97]"
          >
            <Monitor size={18} aria-hidden />
            Share my screen
          </button>
          );
          const cameraButton = (
          <button
            key="camera"
            type="button"
            onClick={() => startShare('camera')}
            className="flex-1 flex items-center justify-center gap-2 rounded-lg border border-[var(--border-default)] px-4 py-4 hover:bg-[var(--nav-hover-bg)] transition-transform duration-100 active:scale-[0.97]"
          >
            <Camera size={18} aria-hidden />
            Use my camera
          </button>
          );
          return cameraFirst ? [cameraButton, screenButton] : [screenButton, cameraButton];
          })()}
        </div>
      ) : (
        <div className="w-full max-w-md flex flex-col items-center gap-4">
          <div className="flex items-center gap-2 text-sm">
            <span className="inline-block w-2 h-2 rounded-full bg-[var(--status-error)] animate-pulse" aria-hidden />
            Sharing your {share.source === 'camera' ? 'camera' : 'screen'}
            <span className="opacity-60">({share.sentCount} sent)</span>
          </div>
          <button
            type="button"
            onClick={endShare}
            className="flex items-center justify-center gap-2 rounded-lg border border-[var(--border-default)] px-4 py-3 w-full hover:bg-[var(--nav-hover-bg)] transition-transform duration-100 active:scale-[0.97]"
          >
            <Square size={16} aria-hidden />
            Stop sharing
          </button>
        </div>
      )}

      {share.active && mode === 'on-ask' && (
        <button
          type="button"
          onClick={share.flushBuffered}
          className="w-full max-w-md rounded-lg border border-[var(--border-default)] px-4 py-3 hover:bg-[var(--nav-hover-bg)] transition-transform duration-100 active:scale-[0.97]"
        >
          Send what is on screen now
        </button>
      )}

      <fieldset className="w-full max-w-md">
        <legend className="text-sm font-medium mb-2">When should it look?</legend>
        <div className="flex flex-col gap-2">
          {MODES.map((m) => (
            <label key={m.id} className="flex gap-3 items-start rounded-lg border border-[var(--border-default)] px-3 py-2 cursor-pointer transition-transform duration-100 active:scale-[0.97]">
              <input
                type="radio"
                name="share-mode"
                className="mt-1 accent-fg"
                checked={mode === m.id}
                onChange={() => setMode(m.id)}
              />
              <span>
                <span className="block text-sm">{m.label}</span>
                <span className="block text-xs opacity-60">{m.help}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {share.error && (
        <p role="alert" className="flex items-start gap-2 text-sm text-[var(--status-error)] max-w-md">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />
          {share.error}
        </p>
      )}

      {!isConnected && (
        <p className="text-xs opacity-60">Reconnecting...</p>
      )}

      {/*
        Screen sharing from a BROWSER is desktop Chrome and Edge only:
        getDisplayMedia has no support on iOS Safari, Chrome Android or Firefox
        Android. Saying so is better than a picker that never opens.
      */}
      <p className="text-xs opacity-50 max-w-md text-center">
        Sharing a screen needs Chrome or Edge on a computer. On a phone, use the camera.
      </p>

      <ShareLink />
    </div>
  );
}

/**
 * The page's own link, to send to the person being helped (calm test HOME-14:
 * the Live Assist menu only opened /share, with no way to pass it on). Copy and
 * Share appear only where the browser can do them -- the clipboard API needs a
 * secure origin, so on a plain-http LAN address only the link text is offered.
 */
function ShareLink() {
  const url = `${window.location.origin}/share`;
  const [note, setNote] = useState<string | null>(null);
  const canCopy = typeof navigator.clipboard?.writeText === 'function';
  const canShare = typeof navigator.share === 'function';

  const copy = () => {
    navigator.clipboard.writeText(url).then(
      () => setNote('Link copied'),
      (err: unknown) => setNote(`Could not copy: ${err instanceof Error ? err.message : String(err)}`),
    );
  };
  const shareLink = () => {
    navigator.share({ title: 'Show me what you are stuck on', url }).catch((err: unknown) => {
      // Closing the share sheet is a choice, not a failure.
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setNote(`Could not share: ${err instanceof Error ? err.message : String(err)}`);
    });
  };

  return (
    <section aria-label="Send this page" className="w-full max-w-md flex flex-col gap-2 border-t border-line pt-4">
      <p className="text-body text-fg-2">Send this page to the person you are helping:</p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="flex-1 min-w-0 truncate font-mono text-cap text-fg select-all">{url}</code>
        {canCopy && <Button variant="secondary" size="sm" icon={Copy} onClick={copy}>Copy link</Button>}
        {canShare && <Button variant="secondary" size="sm" icon={Share2} onClick={shareLink}>Share</Button>}
      </div>
      {note && <p role="status" className="text-cap text-fg-2">{note}</p>}
    </section>
  );
}
