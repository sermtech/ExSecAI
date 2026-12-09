/**
 * Trained wake-word heads on disk (docs/plans/2026-10-25-rebindable-wake-words.md).
 *
 * `<DATA_ROOT>/CONFIG/wake-heads/<id>.onnx`, one file per head trained with the
 * exsecai-wake-train skill. The catalog the client sees is the built-in heads plus
 * whatever this scan finds; it is scanned per request so a freshly installed head
 * shows up without a restart. Request path: fs/promises only.
 */
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { WAKE_HEAD_ID_RE, phraseOfHeadId } from '../../../core/voice-wake-set.js';

/** `<id>.onnx` -> id, or null when the name is not a valid head file name. */
export function headIdOfFile(name) {
  if (typeof name !== 'string' || !name.endsWith('.onnx')) return null;
  const id = name.slice(0, -'.onnx'.length);
  return WAKE_HEAD_ID_RE.test(id) ? id : null;
}

/**
 * @param {string} dir
 * @returns {Promise<Array<{id:string, phrase:string, names:string[], url:string, sha256:string, bytes:number}>>}
 */
export async function listInstalledWakeHeads(dir) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const heads = [];
  for (const entry of entries) {
    const id = entry.isFile() ? headIdOfFile(entry.name) : null;
    if (!id) continue;
    const bytes = await fs.readFile(path.join(dir, entry.name));
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    heads.push({
      id,
      phrase: phraseOfHeadId(id),
      names: [],
      url: `/api/voice/wake-heads/${id}.onnx?v=${sha256.slice(0, 12)}`,
      sha256,
      bytes: bytes.length,
    });
  }
  return heads.sort((a, b) => a.id.localeCompare(b.id));
}
