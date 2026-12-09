import { useEffect, useRef, useState } from 'react';
import { useDomainMutation } from './useDomainMutation';

/**
 * The "settings form" pattern of the Settings page: local form state, the set
 * of fields the user changed, a server-sync effect, and a save mutation that
 * toasts on success (via the shared useDomainMutation/useToast).
 *
 * DIRTY IS PER FIELD, AND A SAVE COMMITS ONLY THE FIELDS IT NAMES (calm
 * redesign fix SET-02, 2026-10-27). One form can sit behind several Save
 * buttons -- the general advanced-settings form is drawn by ten blocks in five
 * sections -- and a Save that sent the whole form wrote an edit made in a
 * section the user could not see (a lock TTL typed in Budget was committed by
 * the Save in Pipeline and roles). So a block takes a `slice(keys)` of the
 * form: its `update` is TYPED to those keys (a block cannot edit a field it
 * does not save), and its `save` sends only them.
 *
 * `mode` is how the server applies the PUT, and decides what a keyed save sends:
 *  - `patch`   the server merges top-level keys (`PUT /api/settings`), so the
 *              payload is just the saved fields.
 *  - `replace` the server replaces the object whole (`self_evolution`,
 *              `knowledge_graph`, the heartbeat config), so the payload is the
 *              last SERVER state with the saved fields laid over it -- never
 *              another block's unsaved edit.
 *
 * A field typed back to its saved value stops being dirty. A background
 * refetch refreshes every field the user has not touched and never clobbers
 * one they have.
 */
type SaveRequest<T> = { keys: (keyof T)[]; payload: Partial<T>; successMsg: string };

type SaveMode<T> =
  | { mode: 'patch'; mutationFn: (patch: Partial<T>) => Promise<unknown> }
  | { mode: 'replace'; mutationFn: (whole: T) => Promise<unknown> };

export type SettingsFormOptions<TForm, TData> = SaveMode<TForm> & {
  /** Initial form value before server data arrives. */
  initial: TForm;
  /** Server query data to sync into the form (re-syncs whenever it changes). */
  source: TData | undefined | null;
  /** Derive the form from server data (`prev` is the last synced value, for fallbacks). */
  extract: (data: TData, prev: TForm) => TForm;
  /** Query keys to invalidate on success. */
  invalidate: readonly (readonly string[])[];
  /** Toast shown on successful save. */
  successMsg: string;
};

/** What one block of a form gets: read the whole form, edit and save its own fields. */
export interface FormSlice<T, K extends keyof T> {
  form: T;
  update: (partial: Partial<Pick<T, K>>) => void;
  /** Update and save at once -- for a control that saves as it changes. */
  commit: (partial: Partial<Pick<T, K>>) => void;
  dirty: boolean;
  save: () => void;
  mutation: { isPending: boolean };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function useSettingsForm<TForm extends object, TData = unknown>(opts: SettingsFormOptions<TForm, TData>) {
  const [form, setForm] = useState<TForm>(opts.initial);
  const [dirtyKeys, setDirtyKeys] = useState<ReadonlySet<keyof TForm>>(() => new Set());
  // Refs so callbacks and the sync effect read the CURRENT values without
  // re-running on every keystroke.
  const formRef = useRef(form);
  formRef.current = form;
  const dirtyRef = useRef(dirtyKeys);
  dirtyRef.current = dirtyKeys;
  /** The last state known to be on the server: what "unchanged" compares against. */
  const baselineRef = useRef<TForm>(opts.initial);

  const mutation = useDomainMutation(
    async (req: SaveRequest<TForm>) => {
      await (opts.mode === 'patch'
        ? opts.mutationFn(req.payload)
        : opts.mutationFn({ ...baselineRef.current, ...req.payload }));
      return req.successMsg;
    },
    {
      invalidate: opts.invalidate,
      successMsg: (msg) => msg,
      errorMsg: 'Save failed',
      onSuccess: (_data, req) => {
        baselineRef.current = { ...baselineRef.current, ...req.payload };
        // A field edited again while the save was in flight stays dirty.
        setDirtyKeys(prev => {
          const next = new Set(prev);
          for (const k of req.keys) if (same(formRef.current[k], req.payload[k])) next.delete(k);
          return next;
        });
      },
    },
  );

  // Sync server data into the form when `source` changes: untouched fields
  // take the server's value, touched ones keep the user's.
  useEffect(() => {
    if (opts.source === undefined || opts.source === null) return;
    const fresh = opts.extract(opts.source as TData, baselineRef.current);
    baselineRef.current = fresh;
    const dirty = dirtyRef.current;
    setForm(prev => {
      const next = { ...fresh };
      for (const k of dirty) next[k] = prev[k];
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts.source]);

  const update = (partial: Partial<TForm>) => {
    setForm(prev => ({ ...prev, ...partial }));
    setDirtyKeys(prev => {
      const next = new Set(prev);
      for (const k of Object.keys(partial) as (keyof TForm)[]) {
        if (same(partial[k], baselineRef.current[k])) next.delete(k);
        else next.add(k);
      }
      return next;
    });
  };

  const saveKeys = (keys: readonly (keyof TForm)[], successMsg = opts.successMsg, from: TForm = formRef.current) => {
    const payload: Partial<TForm> = {};
    for (const k of keys) payload[k] = from[k];
    mutation.mutate({ keys: [...keys], payload, successMsg });
  };

  const isDirty = (keys: readonly (keyof TForm)[]) => keys.some(k => dirtyKeys.has(k));
  const isSaving = (keys: readonly (keyof TForm)[]) =>
    mutation.isPending && !!mutation.variables?.keys.some(k => keys.includes(k));

  /** `successMsg` overrides the form's toast for this block's saves. */
  function slice<K extends keyof TForm>(keys: readonly K[], successMsg = opts.successMsg): FormSlice<TForm, K> {
    return {
      form,
      update: (partial) => update(partial as Partial<TForm>),
      commit: (partial) => {
        const next = { ...formRef.current, ...partial };
        update(partial as Partial<TForm>);
        saveKeys(Object.keys(partial) as (keyof TForm)[], successMsg, next);
      },
      dirty: isDirty(keys),
      save: () => saveKeys(keys.filter(k => dirtyKeys.has(k)), successMsg),
      mutation: { isPending: isSaving(keys) },
    };
  }

  const allKeys = Object.keys(form) as (keyof TForm)[];

  return {
    form,
    update,
    /** Any field changed and not yet saved. */
    dirty: dirtyKeys.size > 0,
    dirtyKeys,
    isDirty,
    /** Save every changed field. */
    save: () => saveKeys([...dirtyKeys]),
    /** Save the changed fields among `keys`. */
    saveDirty: (keys: readonly (keyof TForm)[]) => saveKeys(keys.filter(k => dirtyKeys.has(k))),
    isSaving,
    mutation,
    slice,
    /** The whole form as one slice -- for a form drawn by a single block. */
    all: () => slice(allKeys),
  };
}
