import { createContext, useContext, useState } from 'react';
import { ChevronDown, ChevronRight, CornerDownLeft } from 'lucide-react';
import { TOUCH_ICON } from './shared';

import { pathToExpr, REF_MIME } from '../../lib/reference-drag';
import { referenceText } from '../../lib/references';
import { cellText, schemaOf, tableOf, type Seg } from '../../lib/value-schema';
import { ReferenceTargetContext } from './reference-target';

/**
 * One node's recorded value, as the executor SNAPSHOTTED it
 * (`scripts/automation/src/run/node-outputs.ts`).
 *
 * The snapshot marks every shape it had to change -- `{$type: 'Map'}`,
 * `{$type: 'Error'}`, `{$truncated: 7}`, a `[truncated N chars]` suffix -- and
 * this renders each marker AS what it stands for, so a reader never mistakes a
 * cut value for the whole one or an Error for an object with a `message` key.
 *
 * Four views, as n8n offers: a TREE for reading (strings with newlines shown as
 * text, deep values folded), a SCHEMA (the field list with types), a TABLE (an
 * array of records) and the raw JSON for copying.
 *
 * WITH A `source`, FIELDS CAN BE DRAGGED onto a template setting. `source.root`
 * is what a reference calls this node (`lib/references.ts#referenceRootFor`, the
 * one rule for who may be named); `source.blocked` is why nothing here may be
 * referenced, said on the pane instead of dropping the handles without a word.
 * The payload is the expression without braces (`lib/reference-drag.ts`).
 * Without a `source` this is the read-only viewer it always was.
 */
export type DataSource = { root: string } | { blocked: string };

const DataSourceContext = createContext<DataSource | undefined>(undefined);

type Mode = 'tree' | 'schema' | 'table' | 'json';

/** More keys than this and a tree is a wall; the field list is the way in. */
const SCHEMA_DEFAULT_KEYS = 12;

function defaultMode(value: unknown): Mode {
  if (value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > SCHEMA_DEFAULT_KEYS) return 'schema';
  return 'tree';
}

export default function DataView({ value, source }: { value: unknown; source?: DataSource }) {
  const [mode, setMode] = useState<Mode>(() => defaultMode(value));
  const tabular = recordTable(value) !== null;
  const modes: Mode[] = tabular ? ['tree', 'schema', 'table', 'json'] : ['tree', 'schema', 'json'];
  return (
    <DataSourceContext.Provider value={source}>
      <div className="min-w-0">
        <div className="mb-1.5 flex gap-1 coarse:gap-2">
          {modes.map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              className={`relative rounded-[5px] border px-1.5 py-px text-micro capitalize before:absolute before:-inset-px before:content-[''] fine:min-h-6 coarse:min-h-11 coarse:px-3 ${
                mode === m
                  ? 'border-line-strong bg-surface-2 text-fg'
                  : 'border-line text-fg-muted hover:text-fg-2'
              }`}
            >
              {m}
            </button>
          ))}
        </div>
        {source && 'blocked' in source && (
          <p className="mb-1.5 text-micro leading-snug text-fg-muted">Fields here cannot be dragged: {source.blocked}</p>
        )}
        {mode === 'json' ? (
          <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-all rounded-md border border-line bg-surface-2 p-2 font-mono text-mini text-fg">
            {JSON.stringify(value, null, 2)}
          </pre>
        ) : mode === 'schema' ? (
          <SchemaView value={value} />
        ) : mode === 'table' ? (
          <TableView value={value} />
        ) : (
          <div className="font-mono text-mini leading-relaxed">
            <Value v={value} depth={0} path={[]} />
          </div>
        )}
      </div>
    </DataSourceContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Drag handles
// ---------------------------------------------------------------------------

const HANDLE =
  'cursor-grab rounded-[3px] hover:bg-surface-2 active:cursor-grabbing';

/** What dragging or inserting the field at `segments` means: the expression, or why not. */
function useFieldRef(segments: Seg[] | null): { expr: string | null; why: string | null; active: boolean } {
  const source = useContext(DataSourceContext);
  if (!source) return { expr: null, why: null, active: false };
  if ('blocked' in source) return { expr: null, why: source.blocked, active: true };
  const expr = segments === null ? null : pathToExpr(source.root, segments);
  return {
    expr,
    why: expr === null ? 'This key cannot be written in a reference.' : null,
    active: true,
  };
}

/** Starts a drag carrying `expr`, and tells the boxes that can take it to light up. */
function useDragStart(expr: string | null) {
  const target = useContext(ReferenceTargetContext);
  return {
    onDragStart: (e: React.DragEvent) => {
      if (expr === null) return;
      // The inner-most handle wins: a folded Row nests other handles inside.
      e.stopPropagation();
      e.dataTransfer.setData(REF_MIME, expr);
      e.dataTransfer.effectAllowed = 'copy';
      target.setDragging(true);
    },
    onDragEnd: () => target.setDragging(false),
  };
}

/** A label that can be dragged, or says why it cannot. Renders plain text without a source. */
function Handle({ segments, className = '', children }: {
  segments: Seg[] | null;
  className?: string;
  children: React.ReactNode;
}) {
  const { expr, why, active } = useFieldRef(segments);
  const drag = useDragStart(expr);
  if (!active) return <span className={className}>{children}</span>;
  if (expr === null) return <span className={className} title={why ?? undefined}>{children}</span>;
  return (
    <span
      draggable
      title={`Drag into a setting to insert ${referenceText(expr)}`}
      className={`${HANDLE} ${className}`}
      {...drag}
    >
      {children}
    </span>
  );
}

/** A standalone chip for a reference that is not a field of a recorded value, e.g. `item`. */
export function RefChip({ expr, label, hint }: { expr: string; label?: string; hint?: string }) {
  const drag = useDragStart(expr);
  const target = useContext(ReferenceTargetContext);
  return (
    <span className="inline-flex items-center gap-1 rounded-[4px] border border-line bg-[var(--surface-wash)] px-1.5 py-0.5 font-mono text-micro text-fg-2">
      <span draggable title={hint ?? `Drag into a setting to insert ${referenceText(expr)}`} className={HANDLE} {...drag}>{label ?? expr}</span>
      <InsertButton expr={expr} target={target} />
    </span>
  );
}

function InsertButton({ expr, target }: { expr: string; target: { insert: ((expr: string) => void) | null } }) {
  return (
    <button
      type="button"
      aria-label={`insert ${expr}`}
      disabled={target.insert === null}
      title={target.insert === null ? 'Click into a template setting first, then insert' : `Insert ${referenceText(expr)} into the setting you last clicked`}
      onClick={() => target.insert?.(expr)}
      className={`inline-flex items-center justify-center rounded-[4px] border border-line p-0.5 text-fg-muted hover:text-fg disabled:opacity-40 ${TOUCH_ICON}`}
    >
      <CornerDownLeft className="h-3 w-3" />
    </button>
  );
}

// ---------------------------------------------------------------------------
// Schema and table
// ---------------------------------------------------------------------------

function SchemaView({ value }: { value: unknown }) {
  const target = useContext(ReferenceTargetContext);
  const { rows, truncated } = schemaOf(value);
  return (
    <div className="font-mono text-mini">
      <ul>
        {rows.map((r) => (
          <SchemaRowView key={r.segments.join('\u0000') || '(value)'} row={r} target={target} />
        ))}
      </ul>
      {truncated && <p className="mt-1 text-micro text-fg-muted">Cut short: deeper or later fields are in the JSON view.</p>}
    </div>
  );
}

function SchemaRowView({ row, target }: { row: ReturnType<typeof schemaOf>['rows'][number]; target: { insert: ((expr: string) => void) | null } }) {
  const { expr, why, active } = useFieldRef(row.writable ? row.segments : null);
  return (
    <li className="flex min-w-0 items-center gap-1.5 py-px" style={{ paddingLeft: `${row.depth * 12}px` }} title={why ?? undefined}>
      <Handle segments={row.writable ? row.segments : null} className="shrink-0 text-fg-2">{row.key}</Handle>
      <span className="shrink-0 rounded-[3px] bg-[var(--surface-wash)] px-1 text-micro text-fg-muted">
        {row.type}{row.count !== null ? ` (${row.count})` : ''}
      </span>
      {row.sample !== null && <span className="min-w-0 flex-1 truncate text-fg-muted">{row.sample}</span>}
      {active && expr !== null && <span className="ml-auto shrink-0"><InsertButton expr={expr} target={target} /></span>}
    </li>
  );
}

/**
 * The table a value draws, or null. One plain record is ONE ROW, as n8n's Table
 * shows a single item (canvas slice 6); its cells then name the field directly,
 * with no row index, because the value is not an array.
 */
function recordTable(value: unknown): { model: NonNullable<ReturnType<typeof tableOf>>; single: boolean } | null {
  const single = value !== null && typeof value === 'object' && !Array.isArray(value);
  const model = tableOf(single ? [value] : value);
  return model ? { model, single } : null;
}

function TableView({ value }: { value: unknown }) {
  const shape = recordTable(value);
  const source = useContext(DataSourceContext);
  const [note, setNote] = useState<string | null>(null);
  if (!shape) return <p className="text-mini text-fg-muted">Not a record or an array of records.</p>;
  const { model, single } = shape;

  function copy(expr: string | null) {
    if (expr === null) return;
    const text = referenceText(expr);
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      setNote('The clipboard is not available on this address (it needs https or localhost).');
      return;
    }
    navigator.clipboard.writeText(text).then(
      () => setNote(`Copied ${text}`),
      () => setNote('The browser refused the copy.'),
    );
  }

  return (
    <div className="min-w-0">
      <div className="max-h-[60vh] overflow-auto rounded-md border border-line">
        <table className="w-full border-collapse font-mono text-mini">
          <thead>
            <tr className="bg-[var(--surface-wash)] text-left text-micro text-fg-muted">
              {!single && <th className="px-1.5 py-1 font-normal">#</th>}
              {model.columns.map((c) => <th key={c} className="px-1.5 py-1 font-normal">{c}</th>)}
            </tr>
          </thead>
          <tbody>
            {model.rows.map((r) => (
              <tr key={r.index} className="border-t border-line">
                {!single && <td className="px-1.5 py-0.5 text-fg-muted">{r.index}</td>}
                {model.columns.map((c) => (
                  <TableCell key={c} segments={single ? [c] : [r.index, c]} v={r.cells[c]} present={c in r.cells} onCopy={copy} hasSource={source !== undefined} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-1 text-micro text-fg-muted">
        {model.rows.length < model.total ? `First ${model.rows.length} of ${model.total} items. ` : ''}
        {model.columnsTruncated ? 'More columns exist than are shown. ' : ''}
        {source !== undefined && !('blocked' in source) ? 'Click a cell to copy its reference, or drag it. ' : ''}
        {note}
      </p>
    </div>
  );
}

function TableCell({ segments, v, present, onCopy, hasSource }: {
  segments: Seg[]; v: unknown; present: boolean; onCopy: (expr: string | null) => void; hasSource: boolean;
}) {
  const { expr, why } = useFieldRef(segments);
  const drag = useDragStart(expr);
  if (!present) return <td className="px-1.5 py-0.5 text-fg-muted" />;
  const usable = hasSource && expr !== null;
  return (
    <td
      className={`max-w-[16rem] truncate px-1.5 py-0.5 ${usable ? 'cursor-pointer hover:bg-surface-2' : ''}`}
      title={usable ? `Click to copy ${referenceText(expr)}, or drag it` : why ?? undefined}
      draggable={usable}
      onClick={() => onCopy(expr)}
      {...(usable ? drag : {})}
    >
      {cellText(v)}
    </td>
  );
}

// ---------------------------------------------------------------------------
// Tree
// ---------------------------------------------------------------------------

type Rec = Record<string, unknown>;

const isRec = (v: unknown): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v);

const MUTED = 'text-fg-muted';

/** Folded by default below this depth, so a large value opens readable. */
const OPEN_DEPTH = 2;

/**
 * `path` is where this value sits under the node's output, or null below a Map,
 * a Set or an Error, whose members a reference cannot address.
 */
function Value({ v, depth, path }: { v: unknown; depth: number; path: Seg[] | null }) {
  if (v === null) return <span className={MUTED}>null</span>;
  if (typeof v === 'string') return <Str s={v} />;
  if (typeof v === 'number') return <span className="text-info">{v}</span>;
  if (typeof v === 'boolean') return <span className="text-[var(--flow-gate)]">{String(v)}</span>;

  if (Array.isArray(v)) {
    return (
      <Fold label={`[${v.length} item${v.length === 1 ? '' : 's'}]`} depth={depth}>
        {v.map((item, i) => <Row key={i} k={String(i)} seg={i} v={item} depth={depth + 1} path={path} />)}
      </Fold>
    );
  }

  if (isRec(v)) {
    if (typeof v['$truncated'] === 'number') {
      return <span className={MUTED}>... {v['$truncated']} more dropped from the record</span>;
    }
    const t = v['$type'];
    if (t === 'Error') return <ErrorValue e={v} depth={depth} />;
    if (t === 'Map' && Array.isArray(v['entries'])) {
      const entries = v['entries'] as unknown[][];
      return (
        <Fold label={`Map (${entries.length})`} depth={depth}>
          {entries.map((pair, i) => <Row key={i} k={keyText(pair[0])} seg={null} v={pair[1]} depth={depth + 1} path={null} />)}
        </Fold>
      );
    }
    if (t === 'Set' && Array.isArray(v['values'])) {
      const values = v['values'] as unknown[];
      return (
        <Fold label={`Set (${values.length})`} depth={depth}>
          {values.map((item, i) => <Row key={i} k={String(i)} seg={null} v={item} depth={depth + 1} path={null} />)}
        </Fold>
      );
    }
    if (t === 'Date') return <span className="text-info">{String(v['iso'])}</span>;
    if (typeof t === 'string') {
      // undefined, Circular, DepthLimit, Function, BigInt, Symbol, Number
      const detail = v['value'] ?? v['name'];
      return <span className={MUTED}>{`<${t}${detail !== undefined ? ` ${String(detail)}` : ''}>`}</span>;
    }
    const keys = Object.keys(v);
    return (
      <Fold label={`{${keys.length} key${keys.length === 1 ? '' : 's'}}`} depth={depth}>
        {keys.map((k) => (
          k === '$truncatedKeys'
            ? <div key={k} className={MUTED}>... {String(v[k])} more keys dropped from the record</div>
            : <Row key={k} k={k} seg={k} v={v[k]} depth={depth + 1} path={path} />
        ))}
      </Fold>
    );
  }
  return <span className={MUTED}>{String(v)}</span>;
}

function keyText(k: unknown): string {
  return typeof k === 'string' ? k : JSON.stringify(k);
}

function Row({ k, seg, v, depth, path }: { k: string; seg: Seg | null; v: unknown; depth: number; path: Seg[] | null }) {
  const own = path !== null && seg !== null ? [...path, seg] : null;
  return (
    <div className="flex min-w-0 gap-1.5">
      <Handle segments={own} className="shrink-0 text-fg-2">{k}:</Handle>
      <div className="min-w-0 flex-1"><Value v={v} depth={depth} path={own} /></div>
    </div>
  );
}

function Fold({ label, depth, children }: { label: string; depth: number; children: React.ReactNode }) {
  const [open, setOpen] = useState(depth < OPEN_DEPTH);
  return (
    <div className="min-w-0">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className={`inline-flex items-center gap-0.5 ${MUTED} hover:text-fg-2 fine:min-h-6 coarse:min-h-11`}
      >
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        {label}
      </button>
      {open && <div className="ml-2 border-l border-line pl-2">{children}</div>}
    </div>
  );
}

/** A multi-line or long string reads as TEXT, which is what an email body is. */
function Str({ s }: { s: string }) {
  if (!s.includes('\n') && s.length <= 120) return <span className="text-ok">&quot;{s}&quot;</span>;
  return (
    // Capped and scrolled: one 4,000-character value must not push every other
    // key off the pane.
    <div className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md border border-line bg-surface-2 px-2 py-1 font-sans text-mini text-fg">
      {s}
    </div>
  );
}

function ErrorValue({ e, depth }: { e: Rec; depth: number }) {
  return (
    <div className="rounded-md border border-err/30 bg-err/10 px-2 py-1 text-err">
      <div className="font-sans text-mini font-semibold">{String(e['name'] ?? 'Error')}: {String(e['message'] ?? '')}</div>
      {typeof e['stack'] === 'string' && (
        <Fold label="stack" depth={OPEN_DEPTH}>
          <pre className="whitespace-pre-wrap break-all text-micro">{e['stack']}</pre>
        </Fold>
      )}
      {e['cause'] !== undefined && (
        <div className="mt-1"><span className="font-sans text-micro">Caused by</span> <Value v={e['cause']} depth={depth + 1} path={null} /></div>
      )}
    </div>
  );
}
