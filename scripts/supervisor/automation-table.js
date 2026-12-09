/**
 * `table` -- CSV tables an automation keeps in its own `data/` folder.
 *
 * ---------------------------------------------------------------------------
 * WHAT IT IS FOR
 * ---------------------------------------------------------------------------
 *
 * `state` remembers what the ENGINE needs between runs (cursors, at-most-once
 * ledgers) and nobody is meant to open it. A client list, a communications log or
 * a product catalogue is different: it is the OWNER'S data, he wants to open it in
 * Excel, an agent step wants to read it, and it must survive a run that failed.
 * So it is a plain CSV at `AUTOMATIONS/<automation>/data/<table>.csv`, next to
 * `graph.json`, and this module is the only thing that reads or writes one.
 *
 * ---------------------------------------------------------------------------
 * THE BOUND
 * ---------------------------------------------------------------------------
 *
 * The table name is whitelisted (`core/automation-paths.js#assertTableName`) and
 * the resulting path goes through `core/safe-path.js#resolveWithin` against the
 * DATA ROOT, so neither a name with a separator nor a `data/` junction that leaves
 * the root can reach another file. `table:<name>` is declared PER TABLE, and read
 * and write share the one entry: the plan says which tables an automation may
 * touch, which is the question an approver can actually answer.
 *
 * ---------------------------------------------------------------------------
 * CONCURRENCY
 * ---------------------------------------------------------------------------
 *
 * Two arming tasks may run one automation at once, and within one run the
 * executor runs ready nodes concurrently. So a write is a read-modify-write held
 * under two locks: a per-table promise chain inside this run (which also keeps
 * calls in the order they were issued, and lets a read see an earlier write of
 * the same run), and a cross-process lock file (`core/locks.js#acquireFileLock`,
 * which FAILS FAST rather than proceeding unlocked).
 *
 * READS TAKE THE LOCK TOO, and that is measured, not cautious: on Windows a
 * rename over a file another process is reading fails with EPERM, and a reader
 * can see ENOENT for an instant while the name is being replaced -- which would
 * read as "table does not exist". Serialising readers with writers removes both.
 * The file is still written atomically (temp + rename), so a program that does
 * NOT take the lock (an agent running `cat`, a spreadsheet) never sees a
 * half-written table; if it holds the file open, our rename fails loudly with
 * EPERM rather than waiting.
 *
 * ---------------------------------------------------------------------------
 * FAIL FAST
 * ---------------------------------------------------------------------------
 *
 * `read` and `lookup` on a table that does not exist THROW naming the path: a typo
 * in a table name must not read as an empty table (an empty client list is exactly
 * what makes every sender look new). `append` and `upsert` create it, with the
 * row's columns as the header. A ragged or unparseable file throws, never a
 * best-effort read.
 *
 * PREVIEW USES THIS SAME CODE. `capture` swaps only the last step: instead of
 * writing, the computed file is handed to `capture(entry)` and the call still
 * returns what a live one would, computed against the real file. Reads are real
 * (and briefly hold the lock, like any read); nothing is written or created, and a
 * preview never makes the data folder.
 */

import fs from 'fs';
import path from 'path';

import { assertAutomationName, assertTableName, resolveAutomationDataDir } from '../core/automation-paths.js';
import { parseCsv, stringifyCsv } from '../core/csv.js';
import { atomicWrite } from '../core/file-ops.js';
import { acquireFileLock } from '../core/locks.js';
import { resolveWithin } from '../core/safe-path.js';

/** How a value becomes a cell: text as is, numbers and booleans printed, nothing as empty, structures as JSON. */
export function encodeCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function encodeRow(row, what) {
  if (typeof row !== 'object' || row === null || Array.isArray(row)) {
    throw new Error(`${what} needs a row object of column -> value`);
  }
  const names = Object.keys(row);
  if (names.length === 0) throw new Error(`${what} needs at least one column`);
  return Object.fromEntries(names.map((name) => [name, encodeCell(row[name])]));
}

function assertMatch(match, what) {
  if (typeof match !== 'string' && typeof match !== 'number') {
    throw new Error(`${what}: the value to match must be text or a number, got ${match === null ? 'null' : typeof match}`);
  }
  const text = String(match);
  // A blank never matches: an empty email would find the first row with a blank cell.
  if (text === '') throw new Error(`${what}: the value to match is empty, and an empty value would match any row with a blank cell`);
  return text;
}

/**
 * @param {object} args
 * @param {string} args.dataRoot
 * @param {string} args.automation - the automation's name; the tables live in ITS data/ folder
 * @param {((entry: object) => void)|null} [args.capture] - preview: receive each write instead of performing it
 * @param {number} [args.lockTimeoutMs]
 * @param {(file: string, text: string) => void} [args.writeFile] - test seam; the default replaces the file atomically
 */
export function createTableStore({ dataRoot, automation, capture = null, lockTimeoutMs = 10_000, writeFile = atomicWrite }) {
  if (typeof dataRoot !== 'string' || dataRoot.length === 0) {
    throw new Error('createTableStore needs a dataRoot: it is the bound on the `table` capability');
  }
  assertAutomationName(automation);
  const dataDir = resolveAutomationDataDir(dataRoot, automation);
  const chains = new Map();

  const fileOf = (table) => {
    assertTableName(table);
    return resolveWithin(dataRoot, `AUTOMATIONS/${automation}/data/${table}.csv`);
  };

  /** `{ columns, rows }`, or null when the file does not exist. */
  const load = (table, file) => {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
    try {
      return parseCsv(text);
    } catch (err) {
      throw new Error(`table "${table}" (${file}) is not a valid CSV: ${err.message}`, { cause: err });
    }
  };

  const loadExisting = (table) => {
    const file = fileOf(table);
    const loaded = load(table, file);
    if (loaded === null) {
      throw new Error(
        `table "${table}" does not exist (looked for ${file}). A table is created by its first append or upsert; ` +
        'to read one first, ship it in the automation\'s data/ folder with a header row.',
      );
    }
    return loaded;
  };

  const requireKey = (table, columns, key) => {
    if (typeof key !== 'string' || !columns.includes(key)) {
      throw new Error(`table "${table}" has no column ${JSON.stringify(key)} (columns: ${columns.join(', ')})`);
    }
  };

  /**
   * Run `work` holding this table's lock: first in this run's queue for the table,
   * then across processes. `create` makes the data folder so the lock has a place
   * to live (a write); a read with no data folder has no file to protect, so it
   * takes no lock and creates nothing.
   */
  const locked = (table, work, { create }) => {
    const job = (chains.get(table) ?? Promise.resolve()).then(async () => {
      let release = () => {};
      if (create) fs.mkdirSync(dataDir, { recursive: true });
      if (fs.existsSync(dataDir)) {
        release = await acquireFileLock(path.join(dataDir, `.${table}.lock`), { timeoutMs: lockTimeoutMs });
      }
      try {
        return work();
      } finally {
        release();
      }
    });
    chains.set(table, job.catch(() => {}));
    return job;
  };

  const readTable = (table) => {
    fileOf(table);
    return locked(table, () => loadExisting(table), { create: false });
  };

  /** One write at a time per table, in this run and across processes. */
  const mutate = (table, compute) => {
    const file = fileOf(table);
    return locked(table, () => {
      const current = load(table, file);
      const outcome = compute(current);
      const csv = stringifyCsv(outcome.columns, outcome.rows);
      if (capture === null) writeFile(file, csv);
      else capture({ table, op: outcome.op, path: file, tableCreated: current === null, created: outcome.created, row: outcome.row, csv });
      return outcome.result;
    }, { create: capture === null });
  };

  /** Fold a row into a table's columns and rows: new columns are added, older rows padded. */
  const widen = (current, encoded) => {
    const columns = current === null ? Object.keys(encoded) : [...current.columns];
    for (const name of Object.keys(encoded)) if (!columns.includes(name)) columns.push(name);
    const rows = (current?.rows ?? []).map((r) => ({ ...r }));
    return { columns, rows };
  };
  const fill = (columns, partial) => Object.fromEntries(columns.map((c) => [c, partial[c] ?? '']));

  return {
    async read(table) {
      return (await readTable(table)).rows;
    },

    async lookup(table, key, match) {
      const what = `table "${table}" lookup`;
      const wanted = assertMatch(match, what);
      const { columns, rows } = await readTable(table);
      requireKey(table, columns, key);
      return rows.find((r) => r[key] === wanted) ?? null;
    },

    async append(table, row) {
      const encoded = encodeRow(row, `table "${table}" append`);
      return mutate(table, (current) => {
        const { columns, rows } = widen(current, encoded);
        const written = fill(columns, encoded);
        rows.push(written);
        // Older rows keep '' in any column this row added.
        return { op: 'append', columns, rows: rows.map((r) => fill(columns, r)), row: written, created: true, result: written };
      });
    },

    async upsert(table, key, match, row) {
      const what = `table "${table}" upsert`;
      const wanted = assertMatch(match, what);
      const encoded = encodeRow(row, what);
      if (typeof key !== 'string' || !Object.hasOwn(encoded, key)) {
        throw new Error(`${what}: the row must include the key column ${JSON.stringify(key)}, or the row it writes could never be found again`);
      }
      if (encoded[key] !== wanted) {
        throw new Error(
          `${what}: the row's ${JSON.stringify(key)} is ${JSON.stringify(encoded[key])} but the value matched on is ` +
          `${JSON.stringify(wanted)}; a row saved that way could never be found again`,
        );
      }
      return mutate(table, (current) => {
        if (current !== null) requireKey(table, current.columns, key);
        const { columns, rows } = widen(current, encoded);
        const index = rows.findIndex((r) => r[key] === wanted);
        const created = index < 0;
        let written;
        if (created) {
          written = fill(columns, encoded);
          rows.push(written);
        } else {
          rows[index] = { ...rows[index], ...encoded };
          written = fill(columns, rows[index]);
        }
        return {
          op: 'upsert', columns, rows: rows.map((r) => fill(columns, r)), row: written, created, result: { row: written, created },
        };
      });
    },
  };
}
