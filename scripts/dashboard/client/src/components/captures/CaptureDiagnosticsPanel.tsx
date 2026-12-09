// TEMPORARY Phase 0 diagnostic -- delete with lib/captureDiagnostics.ts.
/**
 * The Phase 0 readout, mounted on /captures only with `?diag=1`.
 *
 * READ-ONLY with respect to the server: it never starts or stops anything and
 * makes no request. "Test storage" touches only a throwaway IndexedDB database
 * in THIS browser, and "Clear log" only this readout's localStorage keys.
 *
 * The live text is a <pre>, not the textarea: a textarea whose value changes
 * every second cannot be selected by hand on iOS. The textarea holds the
 * SNAPSHOT taken by "Copy report", so it can still be selected when the
 * clipboard is refused (plain-http origins on iOS refuse it).
 */
import { useState } from 'react';
import { Activity, ClipboardCopy, Database, Trash2 } from 'lucide-react';
import { useNow } from '../../hooks/useNow';
import {
  captureDiagnosticsReport, clearCaptureDiagnostics, enableCaptureDiagnostics,
  hasUnexpectedPrevious, runCaptureStorageTest,
} from '../../lib/captureDiagnostics';
import { Button } from '../ui/Button';
import { Textarea } from '../ui/Field';
import { Icon } from '../ui/Icon';

export default function CaptureDiagnosticsPanel() {
  // Enabled on first render (idempotent), so a Rec press made right after the
  // page opens is already measured.
  useState(() => { enableCaptureDiagnostics(); return true; });
  const now = useNow(1000);
  const [snapshot, setSnapshot] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [, setVersion] = useState(0);

  const report = captureDiagnosticsReport(now);
  const previous = hasUnexpectedPrevious();

  async function copy() {
    const text = captureDiagnosticsReport(Date.now());
    setSnapshot(text);
    try {
      await navigator.clipboard.writeText(text);
      setCopyState('Copied. The same text is in the box below.');
    } catch (err) {
      setCopyState(`Clipboard refused (${err instanceof Error ? err.name : 'error'}): `
        + 'select the text in the box below by hand.');
    }
  }

  async function testStorage() {
    setTesting(true);
    try { await runCaptureStorageTest(); } finally {
      setTesting(false);
      setVersion((v) => v + 1);
    }
  }

  return (
    <section
      aria-label="Capture diagnostics"
      className="rounded-lg border border-line bg-surface p-3 mb-4"
    >
      <h2 className="text-title font-semibold flex items-center gap-2">
        <Icon icon={Activity} size="md" />
        Capture diagnostics (temporary)
      </h2>
      <p className="text-mini text-fg-2 mt-1">
        Read-only. Open this page first, then press Rec. Lock the screen, wait, unlock,
        come back here and tap Copy report.
      </p>
      {previous && (
        <p role="alert" className="text-body text-warn mt-2">
          Previous page ended unexpectedly; last heartbeat at
          {' '}{new Date(previous.lastHeartbeatAt).toLocaleTimeString()},
          {' '}{previous.minutesAfterStart.toFixed(1)} min after recording started.
        </p>
      )}
      <div className="flex flex-wrap gap-2 mt-3">
        <Button icon={ClipboardCopy} onClick={() => { void copy(); }}>Copy report</Button>
        <Button icon={Database} loading={testing} disabled={testing} onClick={() => { void testStorage(); }}>
          Test storage
        </Button>
        <Button
          variant="ghost"
          icon={Trash2}
          onClick={() => { clearCaptureDiagnostics(); setSnapshot(null); setCopyState(null); setVersion((v) => v + 1); }}
        >
          Clear log
        </Button>
      </div>
      {copyState && <p className="text-mini text-fg-2 mt-2" role="status">{copyState}</p>}
      {snapshot !== null && (
        <Textarea
          readOnly
          aria-label="Diagnostics report snapshot"
          value={snapshot}
          rows={10}
          className="mt-2 w-full font-mono"
        />
      )}
      <pre className="mt-3 text-mini text-fg-2 font-mono whitespace-pre-wrap break-words">
        {report}
      </pre>
    </section>
  );
}
