/**
 * Find and verify the pinned pocket-tts.exe. With pocket selected and the binary
 * missing or of another version, speech fails with one sentence naming the
 * install command -- never a fallback to another engine (fail fast).
 */
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { TtsError } from '../../contract.js';
import { POCKET_RELEASE, POCKET_INSTALL_DIR, POCKET_INSTALL_COMMAND } from './pin.js';

/** @param {string} codeRoot */
export function pocketExePath(codeRoot) {
  return path.join(codeRoot, ...POCKET_INSTALL_DIR, 'pocket-tts.exe');
}

/**
 * @param {string} exePath
 * @param {{ execFileImpl?: (file: string, args: string[]) => Promise<{ stdout: string }> }} [seams]
 */
export async function checkPocketBinary(exePath, { execFileImpl = promisify(execFile) } = {}) {
  let stdout;
  try {
    ({ stdout } = await execFileImpl(exePath, ['--version']));
  } catch (err) {
    throw new TtsError('ENGINE_NOT_INSTALLED',
      `Pocket TTS is not installed (${exePath}: ${err.code || err.message}). Run: ${POCKET_INSTALL_COMMAND}`);
  }
  const found = String(stdout).trim();
  if (found !== `pocket-tts ${POCKET_RELEASE.version}`) {
    throw new TtsError('ENGINE_NOT_INSTALLED',
      `Pocket TTS at ${exePath} reports "${found}", but ${POCKET_RELEASE.version} is pinned. Run: ${POCKET_INSTALL_COMMAND}`);
  }
}
