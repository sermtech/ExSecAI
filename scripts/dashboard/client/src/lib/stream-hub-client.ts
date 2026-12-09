/**
 * ONE EventSource for every snapshot stream in the app.
 *
 * WHY: a browser allows exactly six HTTP/1.1 connections per origin. The app
 * held six EventSources open at once (tasks twice, ralph-loops, scheduler
 * status, commands, schedule), so the pool was exhausted and every later
 * request queued behind them -- a route's lazy JS chunk included. Measured
 * 2026-07-28: a fetch curl answers in 40ms timed out past 8s from inside the
 * page, and /prompts never rendered within 12s of the click.
 *
 * Subscribers register (topic, handler). The client keeps the UNION of active
 * topics and reconnects -- debounced, because a route mount subscribes several
 * hooks in the same tick -- whenever that set changes. The server re-sends
 * every topic's snapshot on connect, so a reconnect loses nothing.
 *
 * Two components on the same topic share ONE subscription by construction, so
 * the duplicate /api/tasks/stream the old per-hook EventSource produced is not
 * expressible here.
 *
 * No React: the provider (contexts/StreamHubProvider.tsx) owns an instance and
 * the lifecycle, this file owns the connection.
 */

export type StreamSnapshotHandler = (data: unknown) => void;
export type StreamStatusListener = (connected: boolean) => void;

export interface StreamHubClientOptions {
  /** Endpoint that multiplexes topics, e.g. `/api/stream`. */
  baseUrl: string;
  /** Coalescing window for topic-set changes. */
  reconnectDebounceMs?: number;
  /** Seam for tests; defaults to the browser EventSource. */
  createEventSource?: (url: string) => EventSource;
  /** Per-topic server-side compute failure. */
  onTopicError?: (topic: string, message: string) => void;
}

const DEFAULT_RECONNECT_DEBOUNCE_MS = 300;

export class StreamHubClient {
  private readonly baseUrl: string;
  private readonly debounceMs: number;
  private readonly createEventSource: (url: string) => EventSource;
  private readonly onTopicError?: (topic: string, message: string) => void;

  private readonly handlers = new Map<string, Set<StreamSnapshotHandler>>();
  private readonly lastSnapshot = new Map<string, unknown>();
  private readonly statusListeners = new Set<StreamStatusListener>();

  private source: EventSource | null = null;
  private openTopics: string[] = [];
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connected = false;
  private paused = false;
  private closed = false;

  constructor(options: StreamHubClientOptions) {
    this.baseUrl = options.baseUrl;
    this.debounceMs = options.reconnectDebounceMs ?? DEFAULT_RECONNECT_DEBOUNCE_MS;
    this.createEventSource = options.createEventSource ?? ((url) => new EventSource(url));
    this.onTopicError = options.onTopicError;
  }

  /** Subscribe to a topic. Returns the unsubscribe function. */
  subscribe(topic: string, handler: StreamSnapshotHandler): () => void {
    let set = this.handlers.get(topic);
    if (!set) {
      set = new Set();
      this.handlers.set(topic, set);
    }
    set.add(handler);

    // A late subscriber to a topic already on the wire would otherwise wait for
    // the next server-side change, which may be hours away.
    if (this.lastSnapshot.has(topic)) handler(this.lastSnapshot.get(topic));

    this.scheduleReconnect();

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const current = this.handlers.get(topic);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) {
        this.handlers.delete(topic);
        this.lastSnapshot.delete(topic);
        this.scheduleReconnect();
      }
    };
  }

  /** Drop every subscription (used by tests and teardown). */
  unsubscribeAll(): void {
    this.handlers.clear();
    this.lastSnapshot.clear();
    this.scheduleReconnect();
  }

  onStatusChange(listener: StreamStatusListener): () => void {
    this.statusListeners.add(listener);
    return () => { this.statusListeners.delete(listener); };
  }

  isConnected(): boolean { return this.connected; }

  /**
   * Pause the whole connection (the tab went hidden). Subscriptions survive, so
   * resuming reopens with the same topic set and every snapshot is re-sent.
   */
  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) this.closeConnection();
    else this.scheduleReconnect();
  }

  /**
   * Tear down: close the connection and drop every subscription. Reversible by
   * open(), because the provider's effect pairs them -- React StrictMode runs
   * that effect's cleanup and then the effect again on the SAME client in dev,
   * and a one-way close left the dev server with no stream at all.
   */
  close(): void {
    this.closed = true;
    this.cancelReconnect();
    this.closeConnection();
    this.handlers.clear();
    this.lastSnapshot.clear();
  }

  /**
   * Undo close(). Subscriptions registered while closed (StrictMode re-runs the
   * children's effects before the provider's) connect on the next debounce.
   * A no-op on a client that is not closed.
   */
  open(): void {
    if (!this.closed) return;
    this.closed = false;
    this.scheduleReconnect();
  }

  // --- internals -----------------------------------------------------------

  private activeTopics(): string[] {
    return [...this.handlers.keys()].sort();
  }

  private cancelReconnect(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    this.cancelReconnect();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.applyTopics();
    }, this.debounceMs);
  }

  private applyTopics(): void {
    if (this.closed) return;
    const topics = this.activeTopics();

    if (this.paused || topics.length === 0) {
      this.closeConnection();
      return;
    }
    if (this.source && sameTopics(topics, this.openTopics)) return;

    this.closeConnection();
    this.openTopics = topics;

    const params = new URLSearchParams();
    // Repeated parameters rather than one comma-joined value: a topic parameter
    // (a project name, a loop id) may contain a comma, and Express decodes the
    // query before the server could split on an escaped one.
    for (const topic of topics) params.append('topics', topic);
    const url = `${this.baseUrl}?${params.toString()}`;

    const source = this.createEventSource(url);
    this.source = source;

    source.onopen = () => this.setConnected(true);
    // EventSource reconnects on its own; the status flag drives live/stale UI.
    source.onerror = () => this.setConnected(false);

    for (const topic of topics) {
      source.addEventListener(topic, (event) => {
        const data = parseSnapshot((event as MessageEvent).data);
        if (data === PARSE_FAILED) return;
        this.lastSnapshot.set(topic, data);
        for (const handler of this.handlers.get(topic) ?? []) handler(data);
      });
      source.addEventListener(`snapshot_error:${topic}`, (event) => {
        const payload = parseSnapshot((event as MessageEvent).data) as { message?: string };
        const message = payload === PARSE_FAILED ? 'unparseable snapshot_error payload'
          : String(payload?.message ?? 'unknown stream error');
        // A per-topic failure must be visible and must NOT clobber the last good
        // snapshot for that topic.
        if (this.onTopicError) this.onTopicError(topic, message);
        else console.error(`[stream] topic "${topic}": ${message}`);
      });
    }
  }

  private closeConnection(): void {
    if (this.source) {
      this.source.close();
      this.source = null;
    }
    this.openTopics = [];
    this.setConnected(false);
  }

  private setConnected(connected: boolean): void {
    if (this.connected === connected) return;
    this.connected = connected;
    for (const listener of this.statusListeners) listener(connected);
  }
}

const PARSE_FAILED = Symbol('parse-failed') as unknown as never;

function parseSnapshot(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    // Heartbeat comments never reach a named listener, so this is a real
    // malformed frame; report it rather than replacing state with garbage.
    console.error('[stream] dropped an unparseable frame');
    return PARSE_FAILED;
  }
}

function sameTopics(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((topic, i) => topic === b[i]);
}
