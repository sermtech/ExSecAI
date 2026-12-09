import fs from 'fs';
import path from 'path';
import { packDir } from './agent-pack.js';

/**
 * Reversible soft-delete ("quarantine") for skills and agents.
 *
 * Deleting a skill must stop it loading on Claude AND Pi "wherever it is". Skills
 * fan out across four roots via Windows junctions (and sometimes independent real
 * copies), so quarantine, per name: MOVES every real folder to a sibling
 * `<root>_DELETED/` trash and REMOVES every junction to it. Agents are single .md
 * files moved to `AGENTS_DELETED/`. Every action is recorded to a jsonl manifest
 * so it can be restored. Nothing is ever hard-deleted.
 */

// ---------------------------------------------------------------------------
// Low-level fs helpers
// ---------------------------------------------------------------------------

/**
 * Remove a symlink/junction WITHOUT following it into the target. On Windows a
 * directory junction is removed with rmdir, a symlink with unlink; try unlink
 * first and fall back to rmdir. Never uses recursive rm (which would delete the
 * junction target).
 */
export function removeLink(p) {
  try {
    fs.unlinkSync(p);
  } catch (e) {
    if (e.code === 'EPERM' || e.code === 'EISDIR' || e.code === 'EACCES') {
      fs.rmdirSync(p);
    } else {
      throw e;
    }
  }
}

function isLink(p) {
  try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; }
}

function moveDir(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    fs.renameSync(src, dest);
  } catch (e) {
    if (e.code === 'EXDEV') {
      // cross-volume: copy then remove the original
      fs.cpSync(src, dest, { recursive: true });
      fs.rmSync(src, { recursive: true, force: true });
    } else {
      throw e;
    }
  }
}

// Trash dir for a skills root: sibling `<basename>_DELETED`.
function trashDirForRoot(rootDir) {
  return path.join(path.dirname(rootDir), `${path.basename(rootDir)}_DELETED`);
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

function appendRecord(trashLog, record) {
  fs.mkdirSync(path.dirname(trashLog), { recursive: true });
  fs.appendFileSync(trashLog, JSON.stringify(record) + '\n');
}

function readRecords(trashLog) {
  if (!fs.existsSync(trashLog)) return [];
  return fs.readFileSync(trashLog, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => { try { return JSON.parse(line); } catch { return null; } })
    .filter(Boolean);
}

/**
 * Active (not-yet-restored) quarantine records. A quarantine is active unless a
 * later restore record shares its (kind, name, stamp).
 */
export function listTrash(trashLog) {
  const recs = readRecords(trashLog);
  const restored = new Set(
    recs.filter(r => r.op === 'restore').map(r => `${r.kind}:${r.name}:${r.stamp}`)
  );
  return recs
    .filter(r => r.op === 'quarantine' && !restored.has(`${r.kind}:${r.name}:${r.stamp}`))
    .map(r => ({ kind: r.kind, name: r.name, stamp: r.stamp, at: r.at, actions: r.actions }));
}

function latestActive(trashLog, kind, name) {
  const active = listTrash(trashLog).filter(r => r.kind === kind && r.name === name);
  return active.length ? active[active.length - 1] : null;
}

function nowIso() { return new Date().toISOString(); }
function autoStamp() { return nowIso().replace(/[:.]/g, '-'); }

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

/**
 * Quarantine skill `name` across all given roots. For each `<root>/<name>` that
 * exists: a real dir is moved to `<root>_DELETED/<name>__<stamp>`; a junction is
 * removed (its target recorded). Returns the manifest record.
 * @param {{ roots: Array<{dir:string}>, name:string, trashLog:string, stamp?:string }} opts
 */
export function quarantineSkill({ roots, name, trashLog, stamp = autoStamp() }) {
  const actions = [];
  for (const { dir } of roots) {
    const entry = path.join(dir, name);
    if (!fs.existsSync(entry) && !isLink(entry)) continue;
    if (isLink(entry)) {
      let target = null;
      try { target = fs.readlinkSync(entry); } catch { /* dangling */ }
      removeLink(entry);
      actions.push({ type: 'link', root: dir, target });
    } else {
      const dest = path.join(trashDirForRoot(dir), `${name}__${stamp}`);
      moveDir(entry, dest);
      actions.push({ type: 'moved', root: dir, trashPath: dest });
    }
  }
  const record = { op: 'quarantine', kind: 'skill', name, stamp, at: nowIso(), actions };
  appendRecord(trashLog, record);
  writeInFolderMarkers(record);
  return record;
}

/**
 * Restore skill `name` from its latest active quarantine: move real folders back
 * and recreate junctions (best-effort). The real-folder move-back is guaranteed;
 * a failed junction recreation is recorded in `warnings` but does not abort.
 */
export function restoreSkill({ roots, name, trashLog }) {
  const rec = latestActive(trashLog, 'skill', name);
  if (!rec) throw new Error(`no active trash record for skill: ${name}`);
  const warnings = [];
  for (const a of rec.actions) {
    const origin = path.join(a.root, name);
    if (a.type === 'moved') {
      if (fs.existsSync(a.trashPath)) moveDir(a.trashPath, origin);
    } else if (a.type === 'link' && a.target) {
      try {
        if (!fs.existsSync(origin)) fs.symlinkSync(a.target, origin, 'junction');
      } catch (e) {
        warnings.push(`could not recreate junction ${origin} -> ${a.target}: ${e.message}`);
      }
    }
  }
  appendRecord(trashLog, { op: 'restore', kind: 'skill', name, stamp: rec.stamp, at: nowIso() });
  return { name, warnings };
}

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------

/**
 * Quarantine app agent pack `<agentsDir>/<name>/` -> `AGENTS_DELETED/<name>__<stamp>/`
 * (the whole pack folder: agent.md, memory, runs, chats).
 */
export function quarantineAgent({ agentsDir, name, trashLog, stamp = autoStamp() }) {
  const src = packDir(agentsDir, name);
  if (!fs.existsSync(src)) throw new Error(`agent not found: ${name}`);
  const dest = path.join(path.dirname(agentsDir), 'AGENTS_DELETED', `${name}__${stamp}`);
  moveDir(src, dest);
  const record = {
    op: 'quarantine', kind: 'agent', name, stamp, at: nowIso(),
    actions: [{ type: 'moved-pack', dir: agentsDir, trashPath: dest }],
  };
  appendRecord(trashLog, record);
  return record;
}

export function restoreAgent({ agentsDir, name, trashLog }) {
  const rec = latestActive(trashLog, 'agent', name);
  if (!rec) throw new Error(`no active trash record for agent: ${name}`);
  const live = packDir(agentsDir, name);
  if (fs.existsSync(live)) throw new Error(`cannot restore agent "${name}": a pack of that name already exists`);
  const a = rec.actions[0];
  if (a && fs.existsSync(a.trashPath)) moveDir(a.trashPath, live);
  appendRecord(trashLog, { op: 'restore', kind: 'agent', name, stamp: rec.stamp, at: nowIso() });
  return { name };
}

/**
 * Permanently delete agent `name`, whether it is currently quarantined (trash)
 * or still active in `agentsDir`. Checking the trash record first means a
 * caller never needs to quarantine an agent before permanently deleting it --
 * "delete permanently" from an active card is a real, reachable action, not
 * one gated behind a "move to trash first" step that the UI never asks for.
 *
 * The active-pack branch is scoped to `agentsDir` (this app's own AGENTS/
 * folder), so it can never touch a global/plugin agent's file even without an
 * explicit editable check: those live outside `agentsDir` entirely.
 */
export function permanentlyDeleteAgent({ agentsDir, name, trashLog }) {
  const rec = latestActive(trashLog, 'agent', name);
  if (rec) {
    const a = rec.actions[0];
    if (a && fs.existsSync(a.trashPath)) fs.rmSync(a.trashPath, { recursive: true, force: true });
    appendRecord(trashLog, { op: 'permanent-delete', kind: 'agent', name, stamp: rec.stamp, at: nowIso() });
    return { name };
  }
  const src = packDir(agentsDir, name);
  if (!fs.existsSync(src)) throw new Error(`agent not found: ${name}`);
  fs.rmSync(src, { recursive: true, force: true });
  appendRecord(trashLog, { op: 'permanent-delete', kind: 'agent', name, stamp: autoStamp(), at: nowIso() });
  return { name };
}

// Drop a self-contained marker inside each moved skill folder so a trash folder
// is understandable on its own (not required for restore, which uses the jsonl).
function writeInFolderMarkers(record) {
  for (const a of record.actions) {
    if (a.type === 'moved') {
      try {
        fs.writeFileSync(
          path.join(a.trashPath, '.exsecai-trash.json'),
          JSON.stringify({ name: record.name, at: record.at, fromRoot: a.root }, null, 2)
        );
      } catch { /* best-effort */ }
    }
  }
}
