/**
 * Byte sniffing beside the pure `file-types.js` table: what a file IS when its
 * extension is unknown, or claims text. Contract:
 * docs/plans/2026-10-01-one-file-system.md.
 */
import fs from 'fs';
import { kindOf } from './file-types.js';

const SNIFF_BYTES = 8192;

/**
 * 'binary' when the first 8 KB holds a NUL byte or is not valid UTF-8, else
 * 'text'. A multibyte character cut by the 8 KB boundary is not an error.
 * @param {string} absPath
 * @returns {'text'|'binary'}
 */
export function sniffKind(absPath) {
  const fd = fs.openSync(absPath, 'r');
  let bytesRead;
  const buf = Buffer.alloc(SNIFF_BYTES);
  try {
    bytesRead = fs.readSync(fd, buf, 0, SNIFF_BYTES, 0);
  } finally {
    fs.closeSync(fd);
  }
  const chunk = buf.subarray(0, bytesRead);
  if (chunk.includes(0)) return 'binary';
  try {
    // stream:true only when the read filled the buffer: then the tail may be
    // the first half of a character that continues past the sample.
    new TextDecoder('utf-8', { fatal: true }).decode(chunk, { stream: bytesRead === SNIFF_BYTES });
  } catch {
    return 'binary';
  }
  return 'text';
}

/**
 * The kind of a file on disk. A declared image/pdf/video/audio/binary kind is
 * trusted; text, markdown and unknown are sniffed, so bytes that are not text
 * are never decoded as text whatever the name says.
 * @param {string} absPath
 * @returns {import('./file-types.js').FileKind}
 */
export function fileKindAt(absPath) {
  const declared = kindOf(absPath);
  if (declared !== null && declared !== 'text' && declared !== 'markdown') return declared;
  if (sniffKind(absPath) === 'binary') return 'binary';
  return declared ?? 'text';
}
