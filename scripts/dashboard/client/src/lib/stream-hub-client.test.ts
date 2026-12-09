import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { StreamHubClient } from './stream-hub-client';

/**
 * A fake EventSource. jsdom has none, and a real one would need a server; what
 * matters here is WHICH url was opened, how many were opened, and that a named
 * event reaches only the handlers subscribed to that topic.
 */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  readyState = 0;
  closed = false;
  listeners = new Map<string, Set<(e: MessageEvent) => void>>();
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, fn: (e: MessageEvent) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }

  removeEventListener(type: string, fn: (e: MessageEvent) => void) {
    this.listeners.get(type)?.delete(fn);
  }

  close() {
    this.closed = true;
    this.readyState = 2;
  }

  /** Test driver: pretend the server sent `event: <topic>` with this payload. */
  emit(topic: string, data: unknown) {
    const event = { data: JSON.stringify(data) } as MessageEvent;
    for (const fn of this.listeners.get(topic) ?? []) fn(event);
  }

  open() {
    this.readyState = 1;
    this.onopen?.();
  }

  /** The topics this connection asked for, in query order. */
  topics(): string[] {
    return new URL(this.url, 'http://localhost').searchParams.getAll('topics');
  }
}

const DEBOUNCE = 300;

function makeClient() {
  return new StreamHubClient({
    baseUrl: '/api/stream',
    reconnectDebounceMs: DEBOUNCE,
    createEventSource: (url) => new FakeEventSource(url) as unknown as EventSource,
  });
}

const latest = () => FakeEventSource.instances[FakeEventSource.instances.length - 1];
const live = () => FakeEventSource.instances.filter((es) => !es.closed);

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('StreamHubClient', () => {
  it('opens no connection until something subscribes', () => {
    makeClient();
    vi.advanceTimersByTime(1000);
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it('opens ONE connection carrying every subscribed topic', () => {
    const client = makeClient();
    client.subscribe('tasks', () => {});
    client.subscribe('schedule', () => {});
    client.subscribe('commands', () => {});
    // Debounced: nothing opens on the same tick as the subscriptions.
    expect(FakeEventSource.instances).toHaveLength(0);

    vi.advanceTimersByTime(DEBOUNCE);
    expect(live()).toHaveLength(1);
    expect(latest().topics().sort()).toEqual(['commands', 'schedule', 'tasks']);
  });

  it('routes a named event only to that topic subscribers', () => {
    const client = makeClient();
    const onTasks = vi.fn();
    const onSchedule = vi.fn();
    client.subscribe('tasks', onTasks);
    client.subscribe('schedule', onSchedule);
    vi.advanceTimersByTime(DEBOUNCE);

    latest().emit('tasks', [{ name: 't1' }]);
    expect(onTasks).toHaveBeenCalledWith([{ name: 't1' }]);
    expect(onSchedule).not.toHaveBeenCalled();
  });

  it('two subscribers to ONE topic share the connection and both receive', () => {
    const client = makeClient();
    const a = vi.fn();
    const b = vi.fn();
    client.subscribe('tasks', a);
    client.subscribe('tasks', b);
    vi.advanceTimersByTime(DEBOUNCE);

    expect(live()).toHaveLength(1);
    expect(latest().topics()).toEqual(['tasks']);

    latest().emit('tasks', [1]);
    expect(a).toHaveBeenCalledWith([1]);
    expect(b).toHaveBeenCalledWith([1]);
  });

  it('does not reconnect when a second subscriber joins an existing topic', () => {
    const client = makeClient();
    client.subscribe('tasks', () => {});
    vi.advanceTimersByTime(DEBOUNCE);
    const first = latest();

    client.subscribe('tasks', () => {});
    vi.advanceTimersByTime(DEBOUNCE * 2);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(latest()).toBe(first);
    expect(first.closed).toBe(false);
  });

  it('replays the last snapshot to a late subscriber on the same topic', () => {
    const client = makeClient();
    client.subscribe('tasks', () => {});
    vi.advanceTimersByTime(DEBOUNCE);
    latest().emit('tasks', [{ name: 'cached' }]);

    const late = vi.fn();
    client.subscribe('tasks', late);
    expect(late).toHaveBeenCalledWith([{ name: 'cached' }]);
  });

  it('reconnects once, debounced, when several new topics arrive together', () => {
    const client = makeClient();
    client.subscribe('tasks', () => {});
    vi.advanceTimersByTime(DEBOUNCE);
    expect(FakeEventSource.instances).toHaveLength(1);

    client.subscribe('schedule', () => {});
    client.subscribe('commands', () => {});
    client.subscribe('councils', () => {});
    vi.advanceTimersByTime(DEBOUNCE);

    expect(FakeEventSource.instances).toHaveLength(2);
    expect(live()).toHaveLength(1);
    expect(latest().topics().sort()).toEqual(['commands', 'councils', 'schedule', 'tasks']);
  });

  it('drops a topic when its last subscriber unsubscribes, and closes when empty', () => {
    const client = makeClient();
    const offTasks = client.subscribe('tasks', () => {});
    client.subscribe('schedule', () => {});
    vi.advanceTimersByTime(DEBOUNCE);
    expect(latest().topics().sort()).toEqual(['schedule', 'tasks']);

    offTasks();
    vi.advanceTimersByTime(DEBOUNCE);
    expect(latest().topics()).toEqual(['schedule']);
    expect(live()).toHaveLength(1);

    client.unsubscribeAll();
    vi.advanceTimersByTime(DEBOUNCE);
    expect(live()).toHaveLength(0);
  });

  it('stops delivering to an unsubscribed handler', () => {
    const client = makeClient();
    const a = vi.fn();
    const b = vi.fn();
    const off = client.subscribe('tasks', a);
    client.subscribe('tasks', b);
    vi.advanceTimersByTime(DEBOUNCE);

    off();
    vi.advanceTimersByTime(DEBOUNCE);
    latest().emit('tasks', [2]);
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledWith([2]);
  });

  it('reports connection status to listeners', () => {
    const client = makeClient();
    const seen: boolean[] = [];
    client.onStatusChange((connected) => seen.push(connected));
    client.subscribe('tasks', () => {});
    vi.advanceTimersByTime(DEBOUNCE);
    expect(client.isConnected()).toBe(false);

    latest().open();
    expect(client.isConnected()).toBe(true);
    expect(seen.at(-1)).toBe(true);

    latest().onerror?.();
    expect(client.isConnected()).toBe(false);
    expect(seen.at(-1)).toBe(false);
  });

  it('surfaces a per-topic snapshot_error without dropping the topic', () => {
    const onError = vi.fn();
    const client = new StreamHubClient({
      baseUrl: '/api/stream',
      reconnectDebounceMs: DEBOUNCE,
      createEventSource: (url) => new FakeEventSource(url) as unknown as EventSource,
      onTopicError: onError,
    });
    const handler = vi.fn();
    client.subscribe('tasks', handler);
    vi.advanceTimersByTime(DEBOUNCE);

    latest().emit('snapshot_error:tasks', { topic: 'tasks', message: 'compute blew up' });
    expect(onError).toHaveBeenCalledWith('tasks', 'compute blew up');
    expect(handler).not.toHaveBeenCalled();

    latest().emit('tasks', [3]);
    expect(handler).toHaveBeenCalledWith([3]);
  });

  it('pausing closes the connection and resuming reopens it with the same topics', () => {
    const client = makeClient();
    client.subscribe('tasks', () => {});
    client.subscribe('schedule', () => {});
    vi.advanceTimersByTime(DEBOUNCE);
    const first = latest();

    client.setPaused(true);
    expect(first.closed).toBe(true);
    expect(live()).toHaveLength(0);

    client.setPaused(false);
    vi.advanceTimersByTime(DEBOUNCE);
    expect(live()).toHaveLength(1);
    expect(latest().topics().sort()).toEqual(['schedule', 'tasks']);
  });

  it('a paused client does not open a connection for a new subscription', () => {
    const client = makeClient();
    client.setPaused(true);
    client.subscribe('tasks', () => {});
    vi.advanceTimersByTime(DEBOUNCE * 3);
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it('close() tears down the connection and cancels a pending reconnect', () => {
    const client = makeClient();
    client.subscribe('tasks', () => {});
    vi.advanceTimersByTime(DEBOUNCE);
    client.subscribe('schedule', () => {});
    client.close();
    vi.advanceTimersByTime(DEBOUNCE * 3);
    expect(live()).toHaveLength(0);
    expect(FakeEventSource.instances).toHaveLength(1);
  });
  // React StrictMode runs the provider's effect cleanup (close) and then the
  // effect again (open) on the SAME client, and the children re-subscribe in
  // between, while it is closed. A one-way close() left the dev server with a
  // dead stream for the whole session.
  it('open() after close() connects the subscriptions made while it was closed', () => {
    const client = makeClient();
    client.subscribe('tasks', () => {});
    vi.advanceTimersByTime(DEBOUNCE);
    expect(live()).toHaveLength(1);
    client.close();
    expect(live()).toHaveLength(0);
    client.subscribe('tasks', () => {});
    vi.advanceTimersByTime(DEBOUNCE * 3);
    expect(live()).toHaveLength(0);
    client.open();
    vi.advanceTimersByTime(DEBOUNCE);
    expect(live()).toHaveLength(1);
    expect(latest().topics()).toEqual(['tasks']);
  });

  it('open() on a client that was never closed changes nothing', () => {
    const client = makeClient();
    client.subscribe('tasks', () => {});
    vi.advanceTimersByTime(DEBOUNCE);
    client.open();
    vi.advanceTimersByTime(DEBOUNCE * 3);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(live()).toHaveLength(1);
  });
});
