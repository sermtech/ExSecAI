/**
 * The read model over MEMORY/events.jsonl (docs/plans/2026-10-07-read-model.md,
 * phase 2): every ledger query the dashboard serves, answered without
 * re-reading the file.
 *
 * WHY. `/api/events` (every 5 s per client), `/api/events/analytics` (10 s) and
 * the chat cost totals (every banked chat turn) each read and parsed the WHOLE
 * ledger synchronously on the main thread: 49 MB, 370 ms and ~280 MB of heap
 * per call on an idle machine, seconds under contention, one stall of 15.6 s.
 *
 * HOW. The ledger is append-only and written by OTHER processes too
 * (supervisor, agent lanes), so no in-process signal sees every write. Each
 * query first CATCHES UP: one async stat, then only the bytes past the offset
 * already consumed, read asynchronously in slices with a turn of the event loop
 * between them, through the last newline (a torn trailing line waits for its
 * newline). A file that shrank or was replaced is rebuilt from the start.
 *
 * WHAT IS HELD. `stats` rows whole -- every aggregate reads them, and they are
 * 1.4 MB of the 49. Every other row (47.4 MB of it is `audit`, read by no
 * aggregate) is held as an index entry carrying only the fields `filterEvents`
 * reads plus its byte range; the few rows a page returns are read back from
 * disk by offset. The EXISTING `filterEvents` / `aggregateDailyCosts` /
 * `computeAnalytics` run on this state unchanged -- no second copy of any rule.
 * `_lineIndex` is numbered exactly as `readEvents` numbers it.
 */
import fs from 'node:fs';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { filterEvents, aggregateDailyCosts, computeAnalytics } from './parse-events.js';
import { chatCostTotalsFrom } from './cost-tracking.js';

/** Bytes read per slice before yielding the event loop (~10 ms of parsing). */
const SLICE_BYTES = 1 << 20;
const NEWLINE = 0x0a;
/** Where an index entry's full row lives in the file. */
const RAW = Symbol('ledgerRawRange');

/**
 * @param {string} filePath the ledger (`cost-tracking.js#ledgerPath`)
 * @param {{ sliceBytes?: number }} [opts]
 */
export function createLedgerProjection(filePath, { sliceBytes = SLICE_BYTES } = {}) {
  /** @type {any[]} every parsed row in file order: stats whole, others as index entries */
  let rows = [];
  /** @type {any[]} */
  let statsRows = [];
  /** Bytes consumed through the last complete line. */
  let offset = 0;
  /** `dev:ino` of the file `offset` belongs to; a different one is a replaced file. */
  let identity = null;
  let nextLineIndex = 0;
  /** Total bytes read from disk while catching up (tests, telemetry). */
  let bytesRead = 0;
  /** @type {Promise<void>|null} */
  let running = null;
  /** @type {Promise<void>|null} */
  let queued = null;
  /** Bumped by every ingested row and every reset: the state an answer was computed from. */
  let version = 0;
  /**
   * `events()` answers for the CURRENT version, by query. `filterEvents` sorts
   * every row with a Date-allocating comparator -- ~420 ms per `/api/events`
   * poll on the live 31.8k-row ledger (2026-10-07), every 5 s per client -- for
   * an answer that only changes when a row arrives. Only `events()` is cached:
   * `dailyCosts`/`analytics` cut off at "now minus days", so a cached answer
   * would freeze that cutoff. Holds promises, so identical concurrent queries
   * share one computation.
   * @type {Map<string, Promise<any[]>>}
   */
  const answers = new Map();
  let answersVersion = 0;
  const MAX_CACHED_ANSWERS = 50;

  function reset() {
    rows = [];
    statsRows = [];
    offset = 0;
    nextLineIndex = 0;
    version += 1;
  }

  /** Mirrors core/jsonl.js#readJsonl: trim, skip blank, skip malformed. */
  function ingestLine(text, lineOffset, lineLength) {
    const trimmed = text.trim();
    if (!trimmed) return;
    let row;
    try { row = JSON.parse(trimmed); } catch { return; }
    version += 1;
    row._lineIndex = nextLineIndex++;
    if (row.type === 'stats') {
      rows.push(row);
      statsRows.push(row);
      return;
    }
    rows.push({
      type: row.type,
      task: row.task,
      ts: row.ts,
      completed: row.completed,
      _lineIndex: row._lineIndex,
      [RAW]: { offset: lineOffset, length: lineLength },
    });
  }

  async function readNewBytes() {
    let stat;
    try {
      stat = await fs.promises.stat(filePath);
    } catch (err) {
      // No ledger yet is a real state (a fresh data root), not a fault.
      if (/** @type {any} */ (err).code !== 'ENOENT') throw err;
      reset();
      identity = null;
      return;
    }
    const id = `${stat.dev}:${stat.ino}`;
    if ((identity !== null && id !== identity) || stat.size < offset) reset();
    identity = id;
    if (stat.size === offset) return;

    const fh = await fs.promises.open(filePath, 'r');
    try {
      let pos = offset;
      let carry = Buffer.alloc(0);
      while (pos < stat.size) {
        const want = Math.min(sliceBytes, stat.size - pos);
        const buf = Buffer.allocUnsafe(want);
        const { bytesRead: n } = await fh.read(buf, 0, want, pos);
        if (n === 0) break;
        bytesRead += n;
        const chunkStart = pos - carry.length;
        const chunk = carry.length > 0 ? Buffer.concat([carry, buf.subarray(0, n)]) : buf.subarray(0, n);
        pos += n;
        const lastNewline = chunk.lastIndexOf(NEWLINE);
        if (lastNewline === -1) {
          carry = chunk;
          continue;
        }
        let start = 0;
        while (start <= lastNewline) {
          const end = chunk.indexOf(NEWLINE, start);
          ingestLine(chunk.toString('utf8', start, end), chunkStart + start, end - start);
          start = end + 1;
        }
        offset = chunkStart + lastNewline + 1;
        carry = chunk.subarray(lastNewline + 1);
        await nextTurn();
      }
    } finally {
      await fh.close();
    }
  }

  /**
   * Bring the projection up to the file's current end. Concurrent callers share
   * the running catch-up; a caller arriving while one runs gets ONE queued
   * follow-up, so an append made before it asked is never missed.
   * @returns {Promise<void>}
   */
  function catchUp() {
    if (!running) {
      running = readNewBytes().finally(() => { running = null; });
      return running;
    }
    if (!queued) {
      const next = () => { queued = null; return catchUp(); };
      queued = running.then(next, next);
    }
    return queued;
  }

  /** Read index entries back to full rows; full rows pass through. */
  async function hydrate(list) {
    if (!list.some((r) => r[RAW])) return list;
    const fh = await fs.promises.open(filePath, 'r');
    try {
      const out = [];
      for (const r of list) {
        if (!r[RAW]) { out.push(r); continue; }
        const { offset: at, length } = r[RAW];
        const buf = Buffer.allocUnsafe(length);
        await fh.read(buf, 0, length, at);
        let row;
        try {
          row = JSON.parse(buf.toString('utf8').trim());
        } catch {
          throw new Error(`ledger changed under a read: line ${r._lineIndex} at byte ${at} no longer parses; retry`);
        }
        row._lineIndex = r._lineIndex;
        out.push(row);
      }
      return out;
    } finally {
      await fh.close();
    }
  }

  return {
    catchUp,
    /** `filterEvents` over the whole ledger, full rows; repeated queries are served from memory. */
    async events(query) {
      await catchUp();
      if (answersVersion !== version) {
        answers.clear();
        answersVersion = version;
      }
      const key = JSON.stringify(query);
      let answer = answers.get(key);
      if (!answer) {
        if (answers.size >= MAX_CACHED_ANSWERS) answers.clear();
        // A copy: filterEvents sorts in place when no filter narrows the list.
        answer = hydrate(filterEvents(rows.slice(), query));
        answers.set(key, answer);
        // A failed read must not be served again.
        answer.catch(() => { if (answers.get(key) === answer) answers.delete(key); });
      }
      return answer;
    },
    async dailyCosts(days) {
      await catchUp();
      return aggregateDailyCosts(statsRows, days);
    },
    async analytics(days) {
      await catchUp();
      return computeAnalytics(statsRows, days);
    },
    /** @returns {Promise<Map<string, number>>} */
    async chatCostTotals() {
      await catchUp();
      return chatCostTotalsFrom(statsRows);
    },
    stats() {
      return { offset, bytesRead, rows: rows.length, statsRows: statsRows.length };
    },
  };
}
