import { describe, it, expect, vi, afterEach } from 'vitest';
import { registerVoiceAssetWorker, type VoiceWorkerEnv } from './registerServiceWorker';
import swSource from '../../public/sw.js?raw';

afterEach(() => vi.restoreAllMocks());

function env(over: Partial<VoiceWorkerEnv> = {}): VoiceWorkerEnv {
  return { prod: true, hasServiceWorker: true, isSecureContext: true, register: vi.fn().mockResolvedValue({}), ...over };
}

describe('registerVoiceAssetWorker', () => {
  it('registers /sw.js in prod on a secure context', async () => {
    const e = env();
    expect(await registerVoiceAssetWorker(e)).toBe(true);
    expect(e.register).toHaveBeenCalledWith('/sw.js');
  });
  it('skips in dev', async () => {
    const e = env({ prod: false });
    expect(await registerVoiceAssetWorker(e)).toBe(false);
    expect(e.register).not.toHaveBeenCalled();
  });
  it('skips and logs info on an insecure origin', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const e = env({ isSecureContext: false });
    expect(await registerVoiceAssetWorker(e)).toBe(false);
    expect(e.register).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledTimes(1);
  });
  it('a rejected register only warns', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const e = env({ register: vi.fn().mockRejectedValue(new Error('boom')) });
    expect(await registerVoiceAssetWorker(e)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('public/sw.js', () => {
  type Handler = (event: unknown) => void;
  function load() {
    const handlers: Record<string, Handler> = {};
    const store = new Map<string, Response>();
    const cache = {
      addAll: vi.fn().mockResolvedValue(undefined),
      match: vi.fn(async (req: Request) => store.get(req.url)),
      put: vi.fn(async (req: Request, res: Response) => { store.set(req.url, res); }),
    };
    const caches = {
      open: vi.fn().mockResolvedValue(cache),
      keys: vi.fn().mockResolvedValue(['exsecai-voice-assets-v0', 'exsecai-voice-assets-v1', 'exsecai-voice-assets-v2', 'exsecai-voice-assets-v3', 'other']),
      delete: vi.fn().mockResolvedValue(true),
    };
    const fetchMock = vi.fn(async () => new Response('net', { status: 200 }));
    const self = {
      addEventListener: (t: string, h: Handler) => { handlers[t] = h; },
      location: { origin: 'https://app.test' },
      clients: { claim: vi.fn().mockResolvedValue(undefined) },
    };
    new Function('self', 'caches', 'fetch', swSource)(self, caches, fetchMock);
    return { handlers, cache, caches, fetchMock, self, store };
  }
  function fetchEvent(url: string, method = 'GET') {
    const respondWith = vi.fn();
    return { event: { request: new Request(url, { method }), respondWith }, respondWith };
  }

  it('install precaches the exact list via addAll', async () => {
    const { handlers, cache } = load();
    let p: Promise<unknown> = Promise.resolve();
    handlers.install({ waitUntil: (x: Promise<unknown>) => { p = x; } });
    await p;
    expect(cache.addAll).toHaveBeenCalledWith([
      '/models/melspectrogram.onnx', '/models/embedding_model.onnx', '/models/hey_jarvis_v0.1.onnx',
      '/ort/ort-wasm-simd.wasm', '/silero_vad_v5.onnx',
      '/models/kws-zh-en/preload.data', '/models/kws-zh-en/preload.js.metadata', '/models/kws-zh-en/en.phone',
      '/models/kws-zh-en/en.extra.phone',
    ]);
  });

  it('activate deletes only older voice caches and claims clients', async () => {
    const { handlers, caches, self } = load();
    let p: Promise<unknown> = Promise.resolve();
    handlers.activate({ waitUntil: (x: Promise<unknown>) => { p = x; } });
    await p;
    // v3 (2026-10-22) added the runtime-cached sherpa kws.wasm, v4 the extra
    // pronunciation lexicon, so every older voice cache goes -- and nothing that is not ours.
    expect(caches.delete).toHaveBeenCalledTimes(4);
    expect(caches.delete).toHaveBeenCalledWith('exsecai-voice-assets-v0');
    expect(caches.delete).toHaveBeenCalledWith('exsecai-voice-assets-v1');
    expect(caches.delete).toHaveBeenCalledWith('exsecai-voice-assets-v2');
    expect(caches.delete).toHaveBeenCalledWith('exsecai-voice-assets-v3');
    expect(self.clients.claim).toHaveBeenCalled();
  });

  it('serves /models/x.onnx from cache without the network', async () => {
    const { handlers, store, fetchMock } = load();
    store.set('https://app.test/models/x.onnx', new Response('cached'));
    const { event, respondWith } = fetchEvent('https://app.test/models/x.onnx');
    handlers.fetch(event);
    const res = await respondWith.mock.calls[0][0] as Response;
    expect(await res.text()).toBe('cached');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to network and caches a 200 on a miss', async () => {
    const { handlers, cache, fetchMock } = load();
    const { event, respondWith } = fetchEvent('https://app.test/ort/ort-wasm-simd.wasm');
    handlers.fetch(event);
    const res = await respondWith.mock.calls[0][0] as Response;
    expect(await res.text()).toBe('net');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(cache.put).toHaveBeenCalledTimes(1);
  });

  // The sherpa runtime (12.5 MB) is emitted by Vite as /assets/kws-<hash>.wasm,
  // a name nothing can list ahead of time, so it is cached on first fetch.
  it('caches the hashed sherpa kws.wasm on first fetch, then serves it without the network', async () => {
    const { handlers, cache, fetchMock } = load();
    const url = 'https://app.test/assets/kws-B7x_9QaZ.wasm';
    const first = fetchEvent(url);
    handlers.fetch(first.event);
    expect(await (await first.respondWith.mock.calls[0][0] as Response).text()).toBe('net');
    expect(cache.put).toHaveBeenCalledTimes(1);

    const second = fetchEvent(url);
    handlers.fetch(second.event);
    await second.respondWith.mock.calls[0][0];
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('touches no other /assets/ file, wasm or not', () => {
    const { handlers } = load();
    for (const u of [
      'https://app.test/assets/index-abc123.js',
      'https://app.test/assets/kws-abc123.js',
      'https://app.test/assets/ort-wasm-simd-abc.wasm',
      'https://app.test/assets/sub/kws-abc.wasm',
      'https://app.test/kws-abc.wasm',
    ]) {
      const { event, respondWith } = fetchEvent(u);
      handlers.fetch(event);
      expect(respondWith, u).not.toHaveBeenCalled();
    }
  });

  it('does not intercept /api/tasks, non-GET, or cross-origin', () => {
    const { handlers } = load();
    const cases: Array<[string, string]> = [
      ['https://app.test/api/tasks', 'GET'],
      ['https://app.test/models/x.onnx', 'POST'],
      ['https://cdn.test/models/x.onnx', 'GET'],
    ];
    for (const [u, m] of cases) {
      const { event, respondWith } = fetchEvent(u, m);
      handlers.fetch(event);
      expect(respondWith).not.toHaveBeenCalled();
    }
  });
});
