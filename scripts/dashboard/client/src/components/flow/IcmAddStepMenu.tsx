import { useRef, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';

import AddNodeMenu, { type AddNodeRequest } from './AddNodeMenu';
import { INPUT } from './shared';
import { Button } from '../ui/Button';
import {
  fetchIcmFlows, fetchIcmInspect, fetchIcmLibrary, icmEditProblem, icmProblem, kitName,
  postIcmCopyStep, postIcmEdit, type IcmLibraryPiece, type IcmSourceDefault,
} from '../../lib/api/icm';
import { indexAfter, type IcmLoaded, type IcmStep } from '../../lib/icm-graph';
import type { CatalogType, NodeCatalog } from '../../lib/types';

/**
 * "Add step" on a KIT: the canvas's own node creator (`AddNodeMenu`, slice 5) with
 * two sources as its catalog. "Library pieces": the ICM library's STORY pieces; picking
 * one and naming the step is one `icm.py edit` (`op: add`). "From other flows": every
 * OTHER kit's steps, labelled `<kit> / <step>`; picking one is one `icm.py copy-step`
 * that adds the SAME piece (no section), and a step with a flow section has a second
 * entry that also copies the section (a copy: later edits of the source do not reach it).
 * Both are placed after the selected step (appended with none), then a re-inspect.
 * A section that needs params this flow lacks is refused with their names; the menu
 * then shows one input per name (prefilled with the source default unless that is `ask`
 * or absent) and retries with `params`. A taken id comes back with a free `suggest`.
 * The client owns no id rule: another flow's step seeds the id with its own id when this
 * flow has no such step, else leaves it EMPTY, and an empty id is sent as `as: 'auto'` (the
 * skill picks the next free one). A taken id just says it exists. The skill's `insert_max`
 * (the closing lessons step stays last) drops `to` when the selected step is already there.
 * Render it inside the canvas's positioned container: the panel docks to its right edge.
 */
export default function IcmAddStepMenu({ inspect, after, only, onChanged, onClose, onWarnings }: {
  inspect: IcmLoaded;
  /** The selected step's id, or null to append. */
  after: string | null;
  /** List only library pieces, or only other flows' steps (the context menu's two items); absent: both. */
  only?: 'library' | 'flows';
  onChanged: () => Promise<unknown>;
  onClose: () => void;
  /** The skill's warnings about a copied step, for the page to show. */
  onWarnings?: (warnings: string[]) => void;
}) {
  const library = useQuery({ queryKey: ['icm-library'], queryFn: fetchIcmLibrary });
  const flows = useQuery({ queryKey: ['icm-flows'], queryFn: fetchIcmFlows });
  const here = kitName(inspect.flow);
  const others = (flows.data?.flows ?? []).filter((f) => f.name !== here);
  const otherInspects = useQueries({
    queries: others.map((f) => ({ queryKey: ['icm-inspect', f.path], queryFn: () => fetchIcmInspect(f.path) })),
  });
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState<CopyRetry | null>(null);
  const otherSteps = others.flatMap((f, i) => {
    const data = otherInspects[i]?.data;
    return data?.flow ? data.steps.map((step) => ({ kit: f.name, step })) : [];
  });
  const catalog = library.data
    ? stepCatalog(only === 'flows' ? [] : library.data, only === 'library' ? [] : otherSteps)
    : null;
  const index = inspect.steps.findIndex((s) => s.id === after);
  const taken = inspect.steps.map((s) => s.id);
  // Past insert_max the skill places a step before the closing lessons step when `to` is absent.
  const to = after === null ? null : indexAfter(inspect, after);
  const place = to === null ? {} : { to };
  /** The type of the catalog entry being filled in: `validateId` only gets the id, and another flow's step may leave it empty. */
  const pickedType = useRef('');

  const copy = async (c: CopyRequest, params?: Record<string, string>) => {
    setError(null);
    try {
      const result = await postIcmCopyStep({
        path: inspect.flow.path, expectSha: inspect.flow.sha256, shared: true,
        from: c.from, as: c.id, ...place, section: c.section, ...(params ? { params } : {}),
      });
      if (result.warnings?.length) onWarnings?.(result.warnings);
      onClose();
    } catch (err) {
      const p = icmProblem(err);
      if (p.kind === 'invalid' && (p.missingParams?.length || p.suggest)) {
        setRetry({ ...c, missing: p.missingParams ?? [], defaults: p.sourceDefaults ?? {}, suggest: p.suggest, n: (retry?.n ?? 0) + 1 });
        if (!p.missingParams?.length) setError(p.errors.join('; '));
      } else {
        setError(icmEditProblem(err));
      }
    }
    await onChanged();
  };

  const add = async (request: AddNodeRequest) => {
    if (request.kind !== 'typed') return;
    const other = parseOtherStep(request.type);
    if (other) {
      await copy({ from: other.from, section: other.section, id: request.id.trim() || 'auto' });
      return;
    }
    setError(null);
    try {
      await postIcmEdit({
        path: inspect.flow.path, expectSha: inspect.flow.sha256,
        op: 'add', step: request.id, use: request.type, ...place,
      });
      onClose();
    } catch (err) {
      setError(icmEditProblem(err));
    }
    await onChanged();
  };

  if (retry) {
    return (
      <CopyRetryPanel
        key={retry.n}
        retry={retry}
        error={error}
        taken={taken}
        onSubmit={(id, params) => void copy({ ...retry, id }, retry.missing.length > 0 ? params : undefined)}
        onCancel={onClose}
      />
    );
  }

  return (
    <AddNodeMenu
      catalog={catalog}
      catalogOnly
      groupTitles={{ act: 'Library pieces', read: 'From other flows' }}
      suggestId={(type) => {
        pickedType.current = type;
        const other = parseOtherStep(type);
        const sourceId = other?.from.split('/')[1] ?? '';
        return taken.includes(sourceId) ? '' : sourceId;
      }}
      harnesses={[]}
      codeOnly={[]}
      validateId={(id) => {
        const name = id.trim();
        if (!name) return parseOtherStep(pickedType.current) ? null : 'Name the step.';
        if (taken.includes(name)) return `A step "${name}" already exists.`;
        return null;
      }}
      onAdd={(request) => void add(request)}
      error={error ?? (library.error ? (library.error as Error).message : null)}
      onDismiss={onClose}
      attachTo={index >= 0 ? after : undefined}
    />
  );
}

/** A copy-step the skill refused: the request, and what it asked for. */
type CopyRequest = { from: string; section: boolean; id: string };
type CopyRetry = CopyRequest & { missing: string[]; defaults: Record<string, IcmSourceDefault>; suggest?: string; n: number };

const OTHER = 'flow-step:';
const OTHER_SECTION = 'flow-step-section:';

/** The catalog type of another kit's step is `flow-step[-section]:<kit>/<step>`; library pieces are `story/...`. */
function parseOtherStep(type: string): { from: string; section: boolean } | null {
  if (type.startsWith(OTHER_SECTION)) return { from: type.slice(OTHER_SECTION.length), section: true };
  if (type.startsWith(OTHER)) return { from: type.slice(OTHER.length), section: false };
  return null;
}

const AUTO_ID_HINT = 'Empty id: the skill picks the next free one.';

const entryOf = (type: string, label: string, group: CatalogType['group'], description: string): CatalogType => ({
  type, kinds: ['step'], group, label, description, settings: {}, itemSettings: [], outputs: { mode: 'none' }, starter: { kind: 'step', config: {} },
});

/** Library story pieces (`act`), then every other kit's steps (`read`). The piece id is the type a library step `use`s. */
function stepCatalog(pieces: IcmLibraryPiece[], others: { kit: string; step: IcmStep }[]): NodeCatalog {
  return {
    types: [
      ...pieces.filter((p) => p.id.startsWith('story/')).map((p) => entryOf(p.id, p.id, 'act', `v${p.version} - ${p.status}`)),
      ...others.flatMap(({ kit, step }) => {
        const label = `${kit} / ${step.id}`;
        const desc = `${step.use}${step.piece ? ` v${step.piece.version} ${step.piece.status}` : ''}. ${AUTO_ID_HINT}`;
        return [
          entryOf(`${OTHER}${kit}/${step.id}`, label, 'read', desc),
          ...(step.flow_section?.trim()
            ? [entryOf(`${OTHER_SECTION}${kit}/${step.id}`, `${label} + section (copy)`, 'read', `copies its section; later edits of ${kit} do not reach it. ${AUTO_ID_HINT}`)]
            : []),
        ];
      }),
    ],
    conditionOps: [],
    referenceRoots: [],
    filters: [],
  };
}

/** The refusal's follow-up: the id the skill suggests, and one default per param the copied section needs. */
function CopyRetryPanel({ retry, error, taken, onSubmit, onCancel }: {
  retry: CopyRetry;
  error: string | null;
  taken: string[];
  onSubmit: (id: string, params: Record<string, string>) => void;
  onCancel: () => void;
}) {
  const [id, setId] = useState(retry.suggest ?? retry.id);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(retry.missing.map((name) => {
    const d = retry.defaults[name];
    // `ask` (and a param the source does not declare) would break existing projects: the owner must give a value.
    return [name, d === undefined || d === null || d === 'ask' ? '' : String(d)];
  })));
  const idProblem = !id.trim() ? 'Name the step.' : taken.includes(id.trim()) ? `A step "${id.trim()}" already exists.` : null;
  const blank = retry.missing.some((name) => !(values[name] ?? '').trim());
  const params = Object.fromEntries(retry.missing.map((name) => [name, (values[name] ?? '').trim()]));
  return (
    <div
      role="dialog"
      aria-label="copy step settings"
      className="absolute inset-y-0 right-0 z-dropdown flex w-[22rem] max-w-full flex-col gap-2 overflow-y-auto border-l border-line bg-bg p-4 shadow-lg"
    >
      <h2 className="text-body font-semibold text-fg">{retry.from}{retry.section ? ' + section' : ''}</h2>
      {error && <div role="alert" className="text-micro text-err">{error}</div>}
      {retry.suggest && (
        <label className="flex flex-col gap-1 text-cap text-fg-2">
          step id
          <input aria-label="step id" className={INPUT} value={id} onChange={(e) => setId(e.target.value)} />
        </label>
      )}
      {retry.missing.length > 0 && (
        <>
          <p className="text-cap text-fg-2">A new value needs a default; `ask` would break existing projects of this flow.</p>
          {retry.missing.map((name) => (
            <label key={name} className="flex flex-col gap-1 text-cap text-fg-2">
              {name}
              <input
                aria-label={name}
                className={INPUT}
                value={values[name] ?? ''}
                onChange={(e) => setValues({ ...values, [name]: e.target.value })}
              />
            </label>
          ))}
        </>
      )}
      {idProblem && <p className="text-micro text-err">{idProblem}</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={blank || idProblem !== null} onClick={() => onSubmit(id.trim(), params)}>
          {retry.missing.length > 0 ? 'Add with these defaults' : 'Add'}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}
