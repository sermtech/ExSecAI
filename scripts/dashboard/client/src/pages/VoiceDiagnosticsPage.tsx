/**
 * Voice diagnostics -- run this ON the device that is failing.
 *
 * Exists because in-browser voice failures surface as one opaque string
 * ("no available backend found"), which points nowhere. This reproduces the
 * decisive probes in order: environment, RAW WebAssembly memory reservation
 * (shared vs non-shared -- the documented iOS killer, with no ONNX involved),
 * the configured runtime, file reachability, then each wake model loaded
 * INDIVIDUALLY so the failing stage is obvious.
 *
 * Reachable at /voice-diagnostics (linked from the voice settings modal).
 */
import { useCallback, useRef, useState } from 'react';
import { loadOrt, ORT_WASM_PATH } from '../lib/ortRuntime';
import { WAKE_WORD_MODEL_URLS } from '../lib/wakeWord';
import { Copy } from 'lucide-react';
import { Button } from '../components/ui/Button';

function errText(e: unknown): string {
  const err = e as { name?: string; message?: string };
  return `${err?.name || 'Error'}: ${err?.message || String(e)}`;
}

/** Try to reserve a WebAssembly.Memory of `mb` megabytes. */
function probeMemory(mb: number, shared: boolean): string {
  const pages = Math.round((mb * 1024 * 1024) / 65536);
  try {
    const desc: WebAssembly.MemoryDescriptor & { shared?: boolean } = { initial: 1, maximum: pages };
    if (shared) desc.shared = true;
    const m = new WebAssembly.Memory(desc);
    return m.buffer.byteLength >= 65536 ? 'ok' : 'odd (empty buffer)';
  } catch (e) {
    return 'FAIL ' + errText(e);
  }
}

export default function VoiceDiagnosticsPage() {
  const [lines, setLines] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const buf = useRef<string[]>([]);

  const log = useCallback((line: string) => {
    buf.current.push(line);
    setLines([...buf.current]);
  }, []);

  const fetchInfo = useCallback(async (url: string): Promise<string> => {
    try {
      const r = await fetch(url);
      const b = await r.arrayBuffer();
      return `${r.status} ${r.headers.get('content-type') || '?'} ${b.byteLength} bytes`;
    } catch (e) {
      return 'FETCH FAIL ' + errText(e);
    }
  }, []);

  const run = useCallback(async () => {
    setRunning(true);
    buf.current = [];
    setLines([]);
    try {
      log('=== ENVIRONMENT ===');
      log('time         ' + new Date().toISOString());
      log('url          ' + location.href);
      log('ua           ' + navigator.userAgent);
      log('cores        ' + (navigator.hardwareConcurrency ?? '?'));
      log('crossOriginIsolated ' + String(typeof crossOriginIsolated !== 'undefined' ? crossOriginIsolated : '?'));
      log('SharedArrayBuffer   ' + String(typeof SharedArrayBuffer !== 'undefined'));
      log('WebGPU (navigator.gpu) ' + (('gpu' in navigator) ? 'present' : 'absent'));
      log('secureContext ' + String(window.isSecureContext));

      log('');
      log('=== WASM MEMORY RESERVATION (non-shared) ===');
      for (const mb of [16, 64, 256, 512, 1024, 2048, 4096]) {
        log(String(mb).padStart(5) + ' MB  ' + probeMemory(mb, false));
      }
      log('');
      log('=== WASM MEMORY RESERVATION (shared / threaded) ===');
      log('(iOS refuses the 2 GB shared reservation that onnxruntime >= 1.19 needs)');
      for (const mb of [16, 256, 1024, 2048]) {
        log(String(mb).padStart(5) + ' MB  ' + probeMemory(mb, true));
      }

      log('');
      log('=== ONNXRUNTIME ===');
      let ort;
      try {
        ort = await loadOrt();
        log('load          ok');
        log('version       ' + (ort.env?.versions?.common ?? '?'));
        log('numThreads    ' + String(ort.env.wasm.numThreads));
        log('wasmPaths     ' + String(ort.env.wasm.wasmPaths));
        log('proxy         ' + String(ort.env.wasm.proxy));
      } catch (e) {
        log('load          FAIL ' + errText(e));
        return;
      }

      log('');
      log('=== FILE REACHABILITY ===');
      log('ort-wasm-simd.wasm  ' + await fetchInfo(ORT_WASM_PATH + 'ort-wasm-simd.wasm'));
      for (const [name, url] of Object.entries(WAKE_WORD_MODEL_URLS)) {
        log(name.padEnd(20) + await fetchInfo(url));
      }

      log('');
      log('=== WAKE MODELS, ONE AT A TIME (the real test) ===');
      let loaded = 0;
      for (const [name, url] of Object.entries(WAKE_WORD_MODEL_URLS)) {
        const t0 = performance.now();
        try {
          const s = await ort.InferenceSession.create(url, { executionProviders: ['wasm'] });
          loaded += 1;
          log(`${name.padEnd(12)} ok   ${Math.round(performance.now() - t0)} ms  in=${JSON.stringify(s.inputNames)}`);
        } catch (e) {
          log(`${name.padEnd(12)} FAIL ${Math.round(performance.now() - t0)} ms  ${errText(e)}`);
          log(`  ^ failing stage. Models loaded before it: ${loaded}`);
          break;
        }
      }
      log(`sessions: ${loaded} / ${Object.keys(WAKE_WORD_MODEL_URLS).length}`);
      if (loaded === Object.keys(WAKE_WORD_MODEL_URLS).length) {
        log('');
        log('ALL WAKE MODELS LOADED -- wake word should work on this device.');
      }
      log('');
      log('=== done ===');
    } finally {
      setRunning(false);
    }
  }, [log, fetchInfo]);

  const copy = useCallback(() => {
    navigator.clipboard?.writeText(lines.join('\n')).catch(() => {});
  }, [lines]);

  return (
    <div className="max-w-4xl mx-auto flex flex-col gap-4">
      <div>
        <h1 className="text-heading font-semibold text-fg mb-1">Voice diagnostics</h1>
        <p className="text-body text-fg-2">
          Run this on the device where voice fails (phone or tablet), then copy the output.
          It probes WebAssembly memory limits directly and loads each wake model separately,
          so the failing stage is identifiable instead of a generic error.
        </p>
      </div>
      <div className="flex gap-2">
        <Button variant="primary" size="lg" loading={running} onClick={run}>
          {running ? 'Running...' : 'Run diagnostics'}
        </Button>
        <Button size="lg" icon={Copy} onClick={copy} disabled={!lines.length}>
          Copy
        </Button>
      </div>
      <pre
        aria-label="Diagnostics output"
        className="text-cap whitespace-pre-wrap font-mono tabular-nums p-3 rounded-xl border border-line bg-surface overflow-auto max-h-[60dvh] min-h-24 text-fg"
      >
        {lines.length ? lines.join('\n') : <span className="font-sans text-fg-muted">The log appears here once you run the diagnostics.</span>}
      </pre>
    </div>
  );
}
