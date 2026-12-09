import { createSnapshotSource, SSE_HEADERS, DEFAULT_HEARTBEAT_MS } from './snapshot-sse.js';

/**
 * stream-hub.js -- ONE SSE connection for every snapshot stream in the app.
 *
 * WHY: a browser allows exactly six HTTP/1.1 connections per origin. The
 * dashboard held six EventSources open at once (tasks, ralph-loops,
 * scheduler status, commands, schedule, and a duplicate tasks), so the pool was
 * exhausted and EVERY later request queued -- a route's lazy JS chunk, its API
 * calls, everything. A fetch curl answers in 40ms timed out past 8s inside the
 * page. Multiplexing every snapshot topic onto one response frees five sockets.
 *
 * A topic descriptor is the SINGLE definition of a stream:
 *
 *   { name, compute, watch, event, emitters, debounceMs }
 *
 * `compute` always takes the topic parameter (undefined when there is none);
 * `watch`, `emitters` and `ignored` may be plain values OR functions of that parameter.
 * The owning route registers its descriptor here AND feeds the same descriptor
 * to its own single-topic `/stream` route via `descriptorOptions`, so the two
 * surfaces cannot drift.
 *
 * Wire format on GET /api/stream?topics=a,b,c :
 *   event: <topic>\ndata: <json snapshot>\n\n
 *   event: snapshot_error:<topic>\ndata: {"topic","message"}\n\n
 *   : heartbeat <ts>            (ONE heartbeat for the whole connection)
 *
 * An unknown topic name is a 400 before any header is written (fail fast). A
 * per-topic compute failure stays per-topic: it must never take down the other
 * five streams sharing the socket.
 */

export class UnknownTopicError extends Error {
  constructor(names) {
    super(`Unknown stream topic(s): ${names.join(', ')}`);
    this.name = 'UnknownTopicError';
    this.topics = names;
  }
}

/** Split "name:param" into its parts. Only the FIRST colon separates. */
export function splitTopic(topic) {
  const i = topic.indexOf(':');
  if (i === -1) return { name: topic, param: undefined };
  return { name: topic.slice(0, i), param: topic.slice(i + 1) };
}

/**
 * Turn a descriptor + parameter into the option bag `createSnapshotSource` and
 * `setupSnapshotSSE` both accept.
 */
export function descriptorOptions(descriptor, param) {
  const resolve = (value) => (typeof value === 'function' ? value(param) : value);
  return {
    compute: () => descriptor.compute(param),
    watch: resolve(descriptor.watch),
    event: descriptor.event,
    emitters: resolve(descriptor.emitters),
    debounceMs: descriptor.debounceMs,
    // Optional watcher tuning (see snapshot-sse.js); absent = the defaults.
    awaitWriteFinish: descriptor.awaitWriteFinish,
    ignored: resolve(descriptor.ignored),
  };
}

/**
 * Read the `topics` query value. Accepts the documented comma-joined form
 * (`?topics=a,b,c`, what curl and the skill use) AND repeated parameters
 * (`?topics=a&topics=b`, what the client sends so a parameter containing a
 * comma cannot be mis-split by Express's own percent-decoding).
 */
export function parseTopicsParam(raw) {
  const parts = Array.isArray(raw) ? raw : [raw];
  const out = [];
  for (const part of parts) {
    if (typeof part !== 'string') continue;
    for (const piece of part.split(',')) {
      const topic = piece.trim();
      if (topic && !out.includes(topic)) out.push(topic);
    }
  }
  return out;
}

export class StreamHub {
  constructor({ heartbeatMs = DEFAULT_HEARTBEAT_MS } = {}) {
    this._descriptors = new Map();
    this._heartbeatMs = heartbeatMs;
    /**
     * ONE live source per full topic string ("tasks:Work"), shared by every
     * connection that asks for it (2026-10-07). Per-connection sources meant N
     * computes per change for N tabs, and N chokidar watchers over TASKS/ for
     * the file-watched topics.
     * @type {Map<string, { source: any, subscribers: Set<{onJson:(json:string)=>void, onError:(message:string)=>void}>,
     *   json: string|null, error: string|null }>}
     */
    this._shared = new Map();
  }

  /**
   * Subscribe to a topic's shared source, creating it on first use. A late
   * joiner is handed the last snapshot (and the last error, if the latest
   * compute failed) instead of forcing a recompute. Throws whatever resolving
   * the topic throws, before anything is created. Returns the unsubscribe;
   * the last one out closes the source.
   * @param {string} topic
   * @param {{onJson:(json:string)=>void, onError:(message:string)=>void}} subscriber
   * @returns {() => void}
   */
  _subscribe(topic, subscriber) {
    let entry = this._shared.get(topic);
    if (entry) {
      entry.subscribers.add(subscriber);
      if (entry.json !== null) subscriber.onJson(entry.json);
      if (entry.error !== null) subscriber.onError(entry.error);
    } else {
      const options = this.optionsFor(topic);
      const created = { source: null, subscribers: new Set([subscriber]), json: null, error: null };
      created.source = createSnapshotSource(options, {
        onSnapshot: (payload) => {
          // Serialized once, however many connections are listening.
          created.json = JSON.stringify(payload);
          created.error = null;
          for (const s of created.subscribers) s.onJson(created.json);
        },
        onError: (message) => {
          created.error = message;
          for (const s of created.subscribers) s.onError(message);
        },
      });
      this._shared.set(topic, created);
      entry = created;
      created.source.start();
    }
    const joined = entry;
    return () => {
      joined.subscribers.delete(subscriber);
      if (joined.subscribers.size > 0) return;
      joined.source.close();
      if (this._shared.get(topic) === joined) this._shared.delete(topic);
    };
  }

  /** Register a topic descriptor. Returns it, so a route can keep the reference. */
  register(descriptor) {
    if (!descriptor || typeof descriptor.name !== 'string' || descriptor.name.length === 0) {
      throw new Error('a stream descriptor requires a non-empty name');
    }
    if (descriptor.name.includes(':') || descriptor.name.includes(',')) {
      throw new Error(`invalid stream topic name "${descriptor.name}": ':' and ',' are wire separators`);
    }
    if (typeof descriptor.compute !== 'function') {
      throw new Error(`stream topic "${descriptor.name}" requires a compute function`);
    }
    if (this._descriptors.has(descriptor.name)) {
      throw new Error(`stream topic "${descriptor.name}" is already registered`);
    }
    this._descriptors.set(descriptor.name, descriptor);
    return descriptor;
  }

  has(name) { return this._descriptors.has(name); }

  names() { return [...this._descriptors.keys()]; }

  /** Resolve a full topic string ("name" or "name:param") to source options. */
  optionsFor(topic) {
    const { name, param } = splitTopic(topic);
    const descriptor = this._descriptors.get(name);
    if (!descriptor) throw new UnknownTopicError([name]);
    return descriptorOptions(descriptor, param);
  }

  /** Express handler for GET /api/stream?topics=... */
  handle(req, res) {
    const topics = parseTopicsParam(req.query.topics);
    if (topics.length === 0) {
      return res.status(400).json({ error: 'topics query parameter is required' });
    }
    const unknown = topics.filter((t) => !this._descriptors.has(splitTopic(t).name));
    if (unknown.length > 0) {
      return res.status(400).json({ error: `Unknown stream topic(s): ${unknown.join(', ')}` });
    }

    res.writeHead(200, { ...SSE_HEADERS });

    let closed = false;
    const write = (chunk) => { if (!closed) res.write(chunk); };
    const writeError = (topic, message) =>
      write(`event: snapshot_error:${topic}\ndata: ${JSON.stringify({ topic, message })}\n\n`);

    const unsubscribes = [];
    for (const topic of topics) {
      try {
        // Resolving watch paths can itself throw (e.g. a ralph loop id that no
        // longer exists). That is this topic's problem, not the connection's.
        unsubscribes.push(this._subscribe(topic, {
          onJson: (json) => write(`event: ${topic}\ndata: ${json}\n\n`),
          onError: (message) => writeError(topic, message),
        }));
      } catch (err) {
        writeError(topic, String((err && err.message) || err));
      }
    }

    const heartbeat = setInterval(() => write(`: heartbeat ${Date.now()}\n\n`), this._heartbeatMs);

    const teardown = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      for (const unsubscribe of unsubscribes) unsubscribe();
      // End the response too: an SSE response left open keeps its socket
      // registered on the HTTP server after the client has gone.
      if (!res.writableEnded) res.end();
    };
    req.on('close', teardown);
    res.on('close', teardown);
  }
}
