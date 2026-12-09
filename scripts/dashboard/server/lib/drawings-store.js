// Excalidraw drawings persistence for a workspace.
//   <ws>/.exsecai/drawings/<name>.excalidraw   (a standard Excalidraw scene:
//     { type:'excalidraw', version, source, elements:[], appState:{}, files:{} })
//
// Drawings are first-class, independent artifacts (a sibling of .exsecai/lessons/).
// The in-app editor and any agent (via the excalidraw skill CLI) both read/write
// these files; a lesson 'drawing' block references one by name (link mode). Same
// fail-fast contract as lesson-store: a missing file reads as null, a present-but-
// corrupt file throws. Names are validated to a safe basename (no traversal).
import fs from 'fs';
import path from 'path';
import { ensureDir, atomicWrite } from '../../../core/file-ops.js';

// A safe drawing name: starts alnum, then alnum/space/underscore/hyphen, <= 80.
// No dots (we own the .excalidraw extension), no path separators, no traversal.
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,79}$/;
const SCENE_MAX_BYTES = 5 * 1024 * 1024; // 5MB (scenes can embed image data in .files)

export const drawingsDir = (ws) => path.join(ws, '.exsecai', 'drawings');

function assertName(name) {
  if (typeof name !== 'string' || !NAME_RE.test(name.trim()) || name.trim() !== name) {
    throw new Error(`Invalid drawing name: ${JSON.stringify(name)}`);
  }
  return name;
}

const drawingPath = (ws, name) => path.join(drawingsDir(ws), assertName(name) + '.excalidraw');

function assertScene(scene) {
  if (!scene || typeof scene !== 'object' || Array.isArray(scene)) throw new Error('scene must be an object');
  if (!Array.isArray(scene.elements)) throw new Error('scene.elements must be an array');
  const json = JSON.stringify(scene);
  if (Buffer.byteLength(json, 'utf8') > SCENE_MAX_BYTES) throw new Error('scene exceeds 5MB size limit');
  return json;
}

// Fail fast: a present-but-corrupt file throws; a missing file is a clean null.
export function readDrawing(ws, name) {
  const p = drawingPath(ws, name);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (err) {
    throw new Error(`Drawing file is corrupt (${path.basename(p)}): ${err.message}`);
  }
}

// Write a scene. On a name collision, auto-suffix (-2, -3, ...) unless overwrite
// is set, in which case the given name is reused. Returns the FINAL name used.
export function writeDrawing(ws, name, scene, { overwrite = false } = {}) {
  assertName(name);
  const json = assertScene(scene);
  ensureDir(drawingsDir(ws));
  let finalName = name;
  if (!overwrite) {
    let n = 2;
    while (fs.existsSync(drawingPath(ws, finalName))) finalName = `${name}-${n++}`;
  }
  const file = finalName + '.excalidraw';
  atomicWrite(drawingPath(ws, finalName), json + '\n');
  const st = fs.statSync(drawingPath(ws, finalName));
  return { name: finalName, file, updatedAt: st.mtime.toISOString(), bytes: st.size };
}

// List every .excalidraw in the drawings folder, newest-first by mtime.
export async function listDrawings(ws) {
  const dir = drawingsDir(ws);
  let names;
  try {
    names = await fs.promises.readdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const files = names.filter((n) => n.endsWith('.excalidraw'));
  const out = await Promise.all(files.map(async (file) => {
    const st = await fs.promises.stat(path.join(dir, file));
    return { name: file.slice(0, -'.excalidraw'.length), file, updatedAt: st.mtime.toISOString(), bytes: st.size, mtimeMs: st.mtimeMs };
  }));
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out.map(({ mtimeMs, ...rest }) => rest); // drop the internal sort key
}

export function deleteDrawing(ws, name) {
  const p = drawingPath(ws, name);
  if (!fs.existsSync(p)) throw new Error(`Drawing not found: ${name}`);
  fs.rmSync(p, { force: true });
  return { ok: true };
}
