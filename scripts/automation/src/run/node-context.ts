/**
 * WHICH NODE IS RUNNING, for anything a body calls.
 *
 * A capability (`caps.llm`, `caps.agent`) is built once per run and does not know
 * which node invoked it, and changing every capability signature to say so would
 * touch every body. The executor instead runs each body inside this async scope,
 * so a capability can ask `currentNodeKey()` and get the SAME key the run record
 * uses (`run-record.ts#nodeKey`, path-qualified for nested nodes).
 *
 * AsyncLocalStorage rather than a module variable: sibling branches run
 * concurrently, and a variable would show one node's key to the other's calls.
 * Nested scopes (a subgraph's inner nodes) shadow the outer one and restore it.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const scope = new AsyncLocalStorage<string>();

/** Run `fn` with `key` as the current node. Used by the executor only. */
export function runInNode<T>(key: string, fn: () => Promise<T>): Promise<T> {
  return scope.run(key, fn);
}

/** The key of the node whose body is executing right now, or null outside one. */
export function currentNodeKey(): string | null {
  return scope.getStore() ?? null;
}
