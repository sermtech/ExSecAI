/**
 * File-scanning helpers for the MEMORY/ indexer.
 *
 * Provides: SKIP_PATTERNS, shouldSkip, collectFiles, chunkText, sha256.
 * Extracted from memory-index.js to keep that module focused on LanceDB
 * orchestration.
 */
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { INDEX_WRITER_LOCK_NAME } from './locks.js';
import { listPacks, packDir, agentFile, memoryFile, memoryDir as packMemoryDir } from './agent-pack.js';
import { slugProblem, isPackFolderName } from './agent-pack-validate.js';
import { parseAgentFile } from './agent-file.js';
import { AGENT_SOURCE_DIR } from './memory-scope.js';

/**
 * Bump whenever chunkText's output changes for the same input. Stored
 * alongside the hash cache; a mismatch forces a full re-chunk and re-embed,
 * because chunk boundaries and char offsets both move and every stored vector
 * becomes invalid.
 *
 * 1 -- blind CHUNK_SIZE sliding window over every file type.
 * 2 -- heading-aware markdown sections with breadcrumb prefixes (2026-09-03).
 */
export const CHUNK_SCHEMA_VERSION = 2;

/** Max characters per chunk. ~400 tokens for MiniLM context window. */
export const CHUNK_SIZE = 1600;
/** Overlap between adjacent chunks to preserve cross-boundary context. 20% of CHUNK_SIZE. */
export const CHUNK_OVERLAP = 320;

/**
 * The user's and the system's authoritative self-description. These are always
 * made candidates by MemoryIndex#search's curated arm, regardless of how they
 * rank against the wider corpus.
 *
 * Why they need the help: measured 2026-09-03 over the real 620-file corpus,
 * a question as direct as "what is my role and where do I work" did not surface
 * `core.md` in the top 200 of EITHER the vector or the full-text arm -- four
 * 100 KB transcripts outrank a 9 KB profile on every general query. That is a
 * RECALL failure, not a ranking one, so no score multiplier can fix it.
 *
 * Keep this list short. Every entry is injected into the candidate set of every
 * search, so a file earns a place here only by being authoritative for the whole
 * corpus, never merely important.
 */
export const CURATED_SOURCES = ['core.md', 'SOUL.md', 'APP-MAP.md'];

// Files/dirs to skip when indexing. THE WATCHER READS THIS TOO, through
// makeWatcherIgnore below -- it is not a second list to keep in step.
export const SKIP_PATTERNS = [
  '.lancedb',
  'daily_cost.json',
  'events.jsonl',
  'subagent-registry.json',
  'announcements',
  'locks',
];

/**
 * A retired snapshot parked BESIDE the thing it is a copy of:
 * `.lancedb.old-20260729`, `knowledge.backup-2026-08-03`. Both date spellings
 * are accepted because both are on the live root.
 *
 * Measured there 2026-09-17, this was not merely untidy on either count.
 * `.lancedb.old-20260729` held 107,725 of MEMORY's 119,408 files -- 90% of the
 * tree, walked by every scan and watched by every watcher, for a dead index.
 * And `knowledge.backup-2026-08-03` was WORSE than wasteful: collectFiles
 * filters by extension only, so its 428 markdown files were indexed as
 * duplicate chunks of files that still existed, putting a stale copy of the
 * corpus into the candidate set of every search.
 *
 * The rule keys on a DATE SUFFIX, never on the words alone -- a directory a
 * person named `backup` or `old-notes` is theirs, and skipping it would drop
 * their own writing out of memory without saying so.
 */
const RETIRED_SNAPSHOT_RE = /\.(?:backup|old)-\d{4}-?\d{2}-?\d{2}$/;

/**
 * Check if a file/dir should be skipped.
 * @param {string} relPath
 * @returns {boolean}
 */
export function shouldSkip(relPath) {
  // Only the FIRST segment can be a retired snapshot root: a dated folder
  // nested deep inside knowledge/ is the user's own filing, not an artifact.
  const [first] = relPath.split(/[/\\]/);
  if (RETIRED_SNAPSHOT_RE.test(first)) return true;
  for (const pattern of SKIP_PATTERNS) {
    if (relPath === pattern || relPath.startsWith(pattern + '/') || relPath.startsWith(pattern + '\\')) {
      return true;
    }
  }
  return false;
}

/**
 * Paths the sync pipeline (or autonomous agent reflection) WRITES INTO
 * MEMORY/. They are indexed like any other file, so they are deliberately not
 * in SKIP_PATTERNS -- but watching them closes a sync -> write -> sync loop
 * that the 2026-05-01 idle-CPU investigation measured at ~1500 CPU-sec per
 * cycle. Matched by basename where the file can appear at any depth.
 */
const WATCH_WRITEBACK_RELPATHS = ['NOTES.md', 'evolution/insights.md'];
const WATCH_WRITEBACK_BASENAMES = ['.knowledge-graph-cache.json'];

/**
 * Build the `ignored` matcher for a chokidar watch over `memoryDir`.
 *
 * THIS IS THE ONE DEFINITION of what the watcher ignores, and it is expressed
 * as a FUNCTION for a reason that cost the live root dearly: chokidar 4 REMOVED
 * glob-string support, and `createPattern` compares a string matcher with
 * `matcher === string` (node_modules/chokidar/index.js). Every double-star glob
 * the watcher used to pass was therefore inert -- measured, announcements/,
 * locks/, daily_cost.json and events.jsonl all fired change events while listed
 * as ignored, and nothing in MEMORY's 119,408 entries was excluded but the one
 * absolute path that happened to carry no glob.
 *
 * It DOES prevent descent, not merely filter events: chokidar tests
 * `_isIgnored` in `_addToNodeFs` before any stat or readdir, and passes the
 * matcher to readdirp as `directoryFilter`. Measured against the live tree, the
 * watch fell from ~109,376 registered entries to 1,425 -- and chokidar takes
 * exactly one OS handle per entry, so that is the whole cost.
 *
 * @param {string} memoryDir
 * @returns {(candidate: string) => boolean}
 */
export function makeWatcherIgnore(memoryDir) {
  const root = path.resolve(memoryDir);
  return (candidate) => {
    const abs = path.resolve(candidate);
    // chokidar tests the ROOT before descending; ignoring it watches nothing.
    if (abs === root) return false;
    const rel = path.relative(root, abs);
    // Outside the root is not ours to ignore.
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    // chokidar normalizes candidates to forward slashes before matching, so
    // compare on a forward-slash path rather than on path.sep.
    const norm = rel.split(path.sep).join('/');
    if (shouldSkip(norm)) return true;
    if (WATCH_WRITEBACK_RELPATHS.includes(norm)) return true;
    if (WATCH_WRITEBACK_BASENAMES.includes(norm.slice(norm.lastIndexOf('/') + 1))) return true;
    // The writer lease (and its atomic-write temp files) is re-stamped every heartbeat;
    // watched, it would schedule a sync every 10 seconds forever.
    if (norm.slice(norm.lastIndexOf('/') + 1).startsWith(INDEX_WRITER_LOCK_NAME)) return true;
    return false;
  };
}

/**
 * Collect all indexable files from MEMORY/.
 * Returns objects with absPath and relPath.
 * @param {string} memoryDir
 * @returns {{ absPath: string, relPath: string }[]}
 */
export function collectFiles(memoryDir) {
  const files = [];
  function walk(dir, rel) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      // Fail fast. Swallowing this returned a PARTIAL file list, and
      // MemoryIndex#_detectChanges treats every cached path missing from the
      // scan as deleted -- so one transient unreadable directory silently
      // orphaned that whole subtree's chunks, entities and edges. Forensics on
      // the live store found 9,583 edge pairs deleted an average of 4.35 times
      // each, which is the shape of files repeatedly vanishing and returning.
      // A loud failed sync that retries is strictly better than quiet deletion.
      throw new Error(`collectFiles: cannot read directory ${dir}: ${e.message}`);
    }
    for (const entry of entries) {
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (shouldSkip(relPath)) continue;
      if (entry.isDirectory()) {
        walk(path.join(dir, entry.name), relPath);
      } else if (entry.isFile() && (entry.name.endsWith('.md') || entry.name.endsWith('.csv'))) {
        files.push({ absPath: path.join(dir, entry.name), relPath });
      }
    }
  }
  walk(memoryDir, '');
  return files;
}

/**
 * The SECOND scan root: every pack's `MEMORY.md` and every .md file under its `MEMORY/` folder, under the data root's
 * AGENTS/, as sources `AGENTS/<slug>/...` (memory-scope.js owns the prefix). A pack whose
 * agent.md says `private: true` contributes NOTHING -- privacy by absence: never chunked,
 * embedded or full-text indexed, and, because _detectChanges treats a cached path missing from
 * the scan as deleted, flipping an agent to private purges its rows on the next scan. A pack
 * with no agent.md cannot prove it is not private, so it is skipped too. Folders starting with
 * `_` or a dot are not packs (listPacks). A missing AGENTS/ is an empty list. Async: no sync fs.
 *
 * @param {string} agentsDir
 * @returns {Promise<{ absPath: string, relPath: string }[]>}
 */
export async function collectAgentFiles(agentsDir) {
  const files = [];
  for (const slug of await listPacks(agentsDir)) {
    if (slugProblem(slug)) continue; // a folder that is not a pack name is not a pack
    let raw;
    try {
      raw = await fsp.readFile(agentFile(agentsDir, slug), 'utf8');
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') continue;
      throw new Error(`collectAgentFiles: cannot read the agent file of ${slug}: ${e.message}`);
    }
    if (parseAgentFile(raw).frontmatter.private === 'true') continue;
    const base = packDir(agentsDir, slug);
    const add = (absPath) => files.push({
      absPath,
      relPath: `${AGENT_SOURCE_DIR}/${slug}/${path.relative(base, absPath).split(path.sep).join('/')}`,
    });
    const hot = memoryFile(agentsDir, slug);
    try {
      await fsp.access(hot);
      add(hot);
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'ENOENT') throw e;
    }
    const walk = async (dir) => {
      let entries;
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch (e) {
        if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return;
        throw new Error(`collectAgentFiles: cannot read directory ${dir}: ${e.message}`);
      }
      for (const entry of entries) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(abs);
        else if (entry.isFile() && entry.name.endsWith('.md')) add(abs);
      }
    };
    await walk(packMemoryDir(agentsDir, slug));
  }
  return files;
}

/**
 * The `ignored` matcher for a chokidar watch over the AGENTS/ root: only what
 * collectAgentFiles reads, plus each pack's agent.md (editing `private` there must trigger a
 * scan). runs/, chats/, skills/, `_` and dot folders and plain files are ignored so a run log never
 * schedules a sync. Same contract as makeWatcherIgnore.
 * @param {string} agentsDir
 * @returns {(candidate: string) => boolean}
 */
export function makeAgentsWatcherIgnore(agentsDir) {
  const root = path.resolve(agentsDir);
  return (candidate) => {
    const abs = path.resolve(candidate);
    if (abs === root) return false;
    const rel = path.relative(root, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    const [slug, inPack] = rel.split(path.sep);
    if (!isPackFolderName(slug)) return true;
    if (inPack === undefined) return slug.endsWith('.md'); // a plain file here is an old flat role, not a pack
    return !(inPack === 'agent.md' || inPack === 'MEMORY.md' || inPack === 'MEMORY');
  };
}

/**
 * A markdown section whose body is shorter than this merges forward into the
 * next section. Without it a heading-dense file explodes into one tiny chunk
 * per heading, which costs embedding time and dilutes nothing useful.
 */
const MIN_SECTION_CHARS = 200;

/** ATX heading at the very start of a line: one to six hashes then whitespace. */
const HEADING_RE = /^(#{1,6})\s/;
/** Fenced code block delimiter, backtick or tilde, up to 3 leading spaces. */
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/**
 * Sliding-window ranges over text[from, to), breaking at newlines when possible.
 * Called with (0, text.length) this is the original whole-file windowing,
 * byte for byte; sections reuse it over their own span.
 * @param {string} text
 * @param {number} from
 * @param {number} to
 * @returns {{ start: number, end: number }[]}
 */
function windowRanges(text, from, to) {
  const ranges = [];
  let start = from;
  while (start < to) {
    let end = Math.min(start + CHUNK_SIZE, to);
    // Try to break at a newline
    if (end < to) {
      const newlineIdx = text.lastIndexOf('\n', end);
      if (newlineIdx > start + CHUNK_SIZE / 2) {
        end = newlineIdx + 1;
      }
    }
    ranges.push({ start, end });
    start = end - CHUNK_OVERLAP;
    if (start < from) start = from;
    if (start >= to) break;
    // Prevent infinite loop on tiny remaining text
    if (end >= to) break;
  }
  return ranges;
}

/**
 * Split markdown into heading sections, each carrying its breadcrumb path.
 * `start`/`end` bound the section BODY only -- the heading line itself lives in
 * the breadcrumb, so it is never counted twice. Text before the first heading
 * is a leading section with an empty breadcrumb. Hashes inside a fenced code
 * block are not headings.
 * @param {string} text
 * @returns {{ breadcrumb: string, start: number, end: number }[]}
 */
function parseSections(text) {
  const sections = [];
  /** @type {{ level: number, line: string }[]} */
  const stack = [];
  let current = { breadcrumb: '', start: 0, end: text.length };
  /** @type {{ ch: string, len: number } | null} */
  let fence = null;
  let offset = 0;

  for (const line of text.split('\n')) {
    const lineStart = offset;
    offset = Math.min(offset + line.length + 1, text.length);

    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fence) {
        fence = { ch: marker[0], len: marker.length };
      } else if (marker[0] === fence.ch && marker.length >= fence.len && fenceMatch[2].trim() === '') {
        fence = null;
      }
      continue;
    }
    if (fence) continue;

    const headingMatch = HEADING_RE.exec(line);
    if (!headingMatch) continue;

    current.end = lineStart;
    sections.push(current);

    const level = headingMatch[1].length;
    while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop();
    stack.push({ level, line: line.replace(/\s+$/, '') });
    current = {
      breadcrumb: stack.map(h => h.line).join(' > '),
      start: Math.min(lineStart + line.length + 1, text.length),
      end: text.length,
    };
  }
  sections.push(current);

  // A heading with no body of its own (a title immediately followed by a
  // sub-heading) is not a section: it survives in its descendants' breadcrumbs.
  // Keeping it would merge it forward and cost the child the deeper path.
  return sections.filter(s => text.slice(s.start, s.end).trim() !== '');
}

/**
 * Merge sections whose span is under MIN_SECTION_CHARS into the following one.
 * A group keeps the breadcrumb of its FIRST section and stays a CONTIGUOUS
 * range of the original text, so the intermediate heading lines it swallows are
 * still present in the body. A trailing group left under the threshold is
 * folded backward into the previous one rather than emitted alone.
 * @param {{ breadcrumb: string, start: number, end: number }[]} sections
 * @returns {{ breadcrumb: string, start: number, end: number }[]}
 */
function groupSections(sections) {
  const groups = [];
  let current = null;
  for (const section of sections) {
    if (current === null) {
      current = { breadcrumb: section.breadcrumb, start: section.start, end: section.end };
    } else {
      current.end = section.end;
    }
    if (current.end - current.start >= MIN_SECTION_CHARS) {
      groups.push(current);
      current = null;
    }
  }
  if (current !== null) {
    if (groups.length > 0) groups[groups.length - 1].end = current.end;
    else groups.push(current);
  }
  return groups;
}

/**
 * Split text into overlapping chunks at paragraph/line boundaries.
 *
 * Markdown takes a heading-aware path: each chunk covers one heading section
 * (or a run of small ones) and its `text` is prefixed with the breadcrumb path
 * of the headings above it, so the embedding carries structural context. Every
 * other extension keeps the blind sliding window.
 *
 * `start_char`/`end_char` are ALWAYS offsets into the original unmodified text
 * and never include the breadcrumb prefix -- `memory_search` reports them to the
 * model as citations.
 *
 * @param {string} text
 * @param {string} source  relative path, stored on each chunk
 * @returns {{ text: string, source: string, start_char: number, end_char: number }[]}
 */
export function chunkText(text, source) {
  const isMarkdown = source.toLowerCase().endsWith('.md');
  const groups = isMarkdown
    ? groupSections(parseSections(text))
    : [{ breadcrumb: '', start: 0, end: text.length }];

  const chunks = [];
  for (const group of groups) {
    const prefix = group.breadcrumb ? `${group.breadcrumb}\n\n` : '';
    for (const range of windowRanges(text, group.start, group.end)) {
      chunks.push({
        text: prefix + text.slice(range.start, range.end),
        source,
        start_char: range.start,
        end_char: range.end,
      });
    }
  }
  return chunks;
}

/**
 * Compute SHA-256 hash of a string.
 * @param {string} content
 * @returns {string}
 */
export function sha256(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}
