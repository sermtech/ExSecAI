import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '../../hooks/useToast';
import {
  getProjectTerminals, putProjectLayout, startTerminal, rerunTerminal, restartTerminal,
  type ProjectTerminalsResponse, type TerminalRow,
} from '../../lib/api/terminal';
import { allTabIds, type SplitOrientation } from '../../lib/split-tree';
import { useTerminalFeed } from './terminal-feed';
import { useTerminalActivity } from './useTerminalActivity';
import { useTerminalRowActions } from './useTerminalRowActions';
import {
  initProjectTerms, needsReconcile, projectTermReducer, rowsOfProject, visibleRows, wsKeyOf,
  type ProjectTermAction, type ProjectTermState,
} from './project-terminals';

/** How long a layout change waits before it is saved, so a burst saves once. */
const LAYOUT_SAVE_MS = 400;

/** Ask for two of the project's terminals side by side; a NEW nonce is a new ask. */
export interface ShowPairRequest {
  first: string;
  second: string;
  nonce: number;
}

export interface ProjectTerminalsApi {
  wsKey: string;
  /** The project's workspace id (null = General). */
  workspaceId: string | null;
  /** Null until the first GET answered. */
  state: ProjectTermState | null;
  loadError: string | null;
  /**
   * A focus request names a terminal not listed yet. Nothing should be reported
   * as "on screen" meanwhile: the report would replace the request.
   */
  focusPending: boolean;
  /** Every terminal of the project, live activity merged in, keyed by id. */
  rowById: ReadonlyMap<string, TerminalRow>;
  /** The same, in layout order. */
  ordered: TerminalRow[];
  dispatch: (action: ProjectTermAction) => void;
  create: (opts?: { split?: SplitOrientation }) => void;
  close: (id: string) => void;
  rename: (id: string, name: string) => void;
  setColor: (id: string, color: string | null) => void;
  restart: (id: string) => void;
  /** Start a STOPPED terminal again (same id); rejects on failure. */
  start: (id: string, opts?: { resume?: boolean; auto?: boolean }) => Promise<unknown>;
  /** As start, then the last command line is typed. */
  rerun: (id: string) => Promise<unknown>;
}

/**
 * One project's terminals. The SERVER owns the list and the layout: the hook
 * loads `GET /projects/:wsKey`, follows the live socket list and the
 * `terminal-activity` topic, and saves layout changes with a debounced PUT.
 *
 * `focusTerminalId` (the chat panel's navigator row) is applied DURING RENDER,
 * not in an effect: the chat panel reveals the surface in the same render, and
 * an effect would first commit the previous terminal as visible. It lands once
 * the terminal is listed, and only once.
 *
 * `showPair` (the chat panel asking for two terminals of the project) is applied
 * the same way: once per nonce, as soon as both terminals are held.
 */
export function useProjectTerminals(
  workspaceId: string | null,
  opts: { focusTerminalId?: string | null; showPair?: ShowPairRequest | null } = {},
): ProjectTerminalsApi {
  const wsKey = wsKeyOf(workspaceId);
  const { showToast } = useToast();
  const feed = useTerminalFeed();
  const activity = useTerminalActivity();
  const rowActions = useTerminalRowActions();

  // Everything below is tagged with the project it belongs to, so a project
  // change WITHOUT a remount can never show the previous project's terminals.
  const [boot, setBoot] = useState<{ wsKey: string; res: ProjectTerminalsResponse } | null>(null);
  const [loadError, setLoadError] = useState<{ wsKey: string; message: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    getProjectTerminals(wsKey)
      .then((res) => { if (!cancelled) setBoot({ wsKey, res }); })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message = (err as Error).message;
        setLoadError({ wsKey, message });
        showToast('error', `Could not load terminals: ${message}`);
      });
    return () => { cancelled = true; };
  }, [wsKey, showToast]);
  const booted = boot && boot.wsKey === wsKey ? boot.res : null;

  // The socket list is live and wins once it has spoken; until then the GET.
  const serverRows = useMemo(() => {
    if (feed) return rowsOfProject(feed, wsKey);
    return booted ? booted.terminals : null;
  }, [feed, booted, wsKey]);
  const serverIds = useMemo(() => serverRows?.map(r => r.id) ?? null, [serverRows]);

  const [tagged, setTagged] = useState<{ wsKey: string; s: ProjectTermState } | null>(null);
  const current = tagged && tagged.wsKey === wsKey ? tagged.s : null;

  // Render-phase derivation: initialise once loaded, reconcile when the list
  // changes, apply a focus request once its terminal is held.
  let next = current;
  if (next === null && booted && serverIds) next = initProjectTerms(booted.layout, serverIds);
  else if (next && serverIds && needsReconcile(next, serverIds)) {
    next = projectTermReducer(next, { type: 'reconcile', serverIds });
  }
  const focusId = opts.focusTerminalId ?? null;
  const held = next && focusId && allTabIds(next.layout).includes(focusId) ? focusId : null;
  const [appliedFocus, setAppliedFocus] = useState<string | null>(null);
  if (held !== appliedFocus) {
    setAppliedFocus(held);
    if (held && next) next = projectTermReducer(next, { type: 'setActive', id: held });
  }
  const pair = opts.showPair ?? null;
  const pairHeld = next && pair && [pair.first, pair.second].every(id => allTabIds(next!.layout).includes(id))
    ? pair.nonce : null;
  const [appliedPairNonce, setAppliedPairNonce] = useState<number | null>(null);
  if (pair && pairHeld !== null && pairHeld !== appliedPairNonce) {
    setAppliedPairNonce(pairHeld);
    if (next) next = projectTermReducer(next, { type: 'showPair', first: pair.first, second: pair.second });
  }
  if (next !== current) setTagged(next ? { wsKey, s: next } : null);
  const state = next;

  const dispatch = useCallback((action: ProjectTermAction) => {
    setTagged(prev => (prev && prev.wsKey === wsKey ? { wsKey, s: projectTermReducer(prev.s, action) } : prev));
  }, [wsKey, setTagged]);

  // --- Saving the layout ---
  const savedRef = useRef<{ wsKey: string; json: string } | null>(null);
  const pendingSaveRef = useRef<{ wsKey: string; layout: object } | null>(null);
  const bootLayoutJson = booted ? JSON.stringify(booted.layout ?? null) : null;
  useEffect(() => {
    if (bootLayoutJson !== null) savedRef.current = { wsKey, json: bootLayoutJson };
  }, [wsKey, bootLayoutJson]);

  const layout = state?.layout ?? null;
  useEffect(() => {
    if (!layout || savedRef.current?.wsKey !== wsKey) return;
    const json = JSON.stringify(layout);
    if (json === savedRef.current.json) return;
    pendingSaveRef.current = { wsKey, layout };
    const timer = setTimeout(() => {
      pendingSaveRef.current = null;
      savedRef.current = { wsKey, json };
      putProjectLayout(wsKey, layout)
        .catch((err: unknown) => showToast('error', `Could not save the terminal layout: ${(err as Error).message}`));
    }, LAYOUT_SAVE_MS);
    return () => clearTimeout(timer);
  }, [layout, wsKey, showToast]);

  // A change made just before leaving is saved on the way out, not dropped.
  useEffect(() => () => {
    const pending = pendingSaveRef.current;
    if (!pending) return;
    putProjectLayout(pending.wsKey, pending.layout)
      .catch((err: unknown) => console.error('[ProjectTerminals] layout save on unmount failed', err));
  }, []);

  // --- Rows, with live activity ---
  const rowById = useMemo(() => {
    const map = new Map<string, TerminalRow>();
    if (!state) return map;
    for (const r of visibleRows(serverRows ?? [], state)) {
      map.set(r.id, activity[r.id] ? { ...r, activity: activity[r.id] } : r);
    }
    return map;
  }, [state, serverRows, activity]);
  const ordered = useMemo(
    () => (state ? allTabIds(state.layout).map(id => rowById.get(id)).filter((r): r is TerminalRow => !!r) : []),
    [state, rowById],
  );

  // --- Actions (all over REST; the live list confirms them) ---
  const fail = useCallback((what: string) => (err: unknown) => {
    showToast('error', `${what}: ${(err as Error).message}`);
  }, [showToast]);

  const create = useCallback((o: { split?: SplitOrientation } = {}) => {
    void rowActions.create(wsKey).then((row) => {
      if (row) dispatch({ type: 'place', row, split: o.split });
    });
  }, [wsKey, dispatch, rowActions]);

  // The row is read at click time (a ref), so the confirm names the terminal's
  // CURRENT command, not the one it ran when the callback was made.
  const rowByIdRef = useRef(rowById);
  useEffect(() => { rowByIdRef.current = rowById; });
  const close = useCallback((id: string) => {
    const row = rowByIdRef.current.get(id);
    if (!row) return; // already gone from the list: nothing left to end
    void rowActions.close({ id, name: row.name, activity: row.activity }).then((closed) => {
      if (closed) dispatch({ type: 'forget', id });
    });
  }, [dispatch, rowActions]);

  const restart = useCallback((id: string) => {
    restartTerminal(id).catch(fail('Could not restart the terminal'));
  }, [fail]);

  const start = useCallback(
    (id: string, opts?: { resume?: boolean; auto?: boolean }) => (opts ? startTerminal(id, opts) : startTerminal(id)),
    [],
  );
  const rerun = useCallback((id: string) => rerunTerminal(id), []);

  return {
    wsKey,
    workspaceId,
    state,
    loadError: loadError && loadError.wsKey === wsKey ? loadError.message : null,
    focusPending: focusId !== null && held === null,
    rowById,
    ordered,
    dispatch,
    create,
    close,
    rename: rowActions.rename,
    setColor: rowActions.setColor,
    restart,
    start,
    rerun,
  };
}
