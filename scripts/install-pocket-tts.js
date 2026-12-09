#!/usr/bin/env node
/**
 * Install the pinned pocket-tts Rust binary into CODE_ROOT/vendor/pocket-tts
 * (docs/plans/2026-10-29-pocket-tts-rust-engine.md, D8).
 *
 *   node scripts/install-pocket-tts.js [--dir=<target>] [--languages=english,portuguese] [--skip-weights]
 *
 * `--languages` defaults to every model the app can start.
 *
 * 1. downloads exactly the pinned release asset (lib/tts/engines/pocket/pin.js);
 * 2. REFUSES it unless its SHA256 equals the pin (the file is deleted);
 * 3. unpacks it and moves pocket-tts.exe (and its LICENSE) into the target;
 * 4. checks `pocket-tts.exe --version` against the pin;
 * 5. fetches EVERY file the binary may load for those languages (pin.js
 *    POCKET_WEIGHTS: gated and ungated model, tokenizer, all voices) into the
 *    Hugging Face cache, each checked against the hub's size and hash, so a
 *    server start never needs the network. The gated repo needs a token with
 *    access (HF_TOKEN or the `hf auth login` token file);
 * 6. runs one short `generate` per language to prove the weights load.
 *
 * It never runs at speech time: with the binary missing, speech fails with an
 * error naming this command.
 */
import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { POCKET_RELEASE, POCKET_INSTALL_DIR, POCKET_WEIGHTS } from './dashboard/server/lib/tts/engines/pocket/pin.js';
import { POCKET_MODEL_IDS, POCKET_VOICES } from './core/tts-engines.js';
import { checkPocketBinary } from './dashboard/server/lib/tts/engines/pocket/binary.js';
import { hfHubCacheDir } from './dashboard/server/lib/tts/engines/pocket/hf-cache.js';
import { exitOnHelp } from './core/cli-help.js';

const USAGE = `usage: node scripts/install-pocket-tts.js [--dir=<target>] [--languages=english,portuguese] [--skip-weights]
  Optional: installs the pinned pocket-tts binary (SHA-256 checked) into vendor/pocket-tts and
  fetches its model weights into the Hugging Face cache. The gated weights need HF_TOKEN or an
  \`hf auth login\` token. Without it, the pocket TTS engine reports this command when used.`;

const run = promisify(execFile);
const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** @param {string} file */
export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    createReadStream(file).on('error', reject).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex')));
  });
}

/** @param {string} file @param {string} expected */
export async function assertSha256(file, expected) {
  const actual = await sha256File(file);
  if (actual !== expected) {
    throw new Error(`refusing ${path.basename(file)}: SHA256 is ${actual}, the pin is ${expected}`);
  }
}

/** @param {string} url @param {string} file */
async function download(url, file) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed: ${url} answered ${res.status}`);
  await fs.writeFile(file, Buffer.from(await res.arrayBuffer()));
}

/**
 * @typedef {{ repo: string, rev: string, path: string, gated?: boolean, ref?: string }} HubFile
 */

/**
 * Every file the pinned binary may load for `languages`.
 * @param {string[]} languages
 * @returns {HubFile[]}
 */
export function pocketWeightFiles(languages) {
  const W = POCKET_WEIGHTS;
  /** @type {HubFile[]} */
  const files = [...W.extra];
  for (const language of languages) {
    const L = /** @type {Record<string, any>} */ (W.languages)[language];
    if (!L) throw new Error(`no pinned pocket weights for "${language}"; known: ${Object.keys(W.languages).join(', ')}`);
    const dir = `languages/${language}`;
    files.push(
      { repo: W.gatedRepo, rev: L.gatedRev, path: `${dir}/model.safetensors`, gated: true },
      { repo: W.repo, rev: L.rev, path: `${dir}/model.safetensors` },
      { repo: W.repo, rev: L.tokenizerRev, path: `${dir}/${L.tokenizer}` },
      ...POCKET_VOICES.map((v) => ({ repo: W.repo, rev: W.voicesRev, path: `${dir}/embeddings/${v}.safetensors` })),
    );
  }
  return files;
}

/** @param {Record<string, string | undefined>} env @param {string} home */
async function hfToken(env, home) {
  if (env.HF_TOKEN) return env.HF_TOKEN;
  const file = env.HF_TOKEN_PATH || path.join(env.HF_HOME || path.join(home, '.cache', 'huggingface'), 'token');
  return (await fs.readFile(file, 'utf8').catch(() => '')).trim() || null;
}

/** @param {string} file */
const exists = (file) => fs.access(file).then(() => true, () => false);

/**
 * Fetch each missing `files` entry into `cacheDir` (snapshots/<rev>/<path>, the
 * layout the binary reads), verified against the hub's size and its LFS sha256
 * or git blob id. Written as `.incomplete` and renamed, so a present file is a
 * whole one, and a re-run with everything present touches no network.
 * @param {{ files: HubFile[], cacheDir: string, token: string | null,
 *   fetchImpl?: typeof fetch, log?: (msg: string) => void }} args
 */
export async function prefetchWeights({ files, cacheDir, token, fetchImpl = fetch, log = () => {} }) {
  const gatedNoToken = files.find((f) => f.gated && !token);
  if (gatedNoToken) {
    throw new Error(`${gatedNoToken.repo} is gated: a Hugging Face token with access is required (set HF_TOKEN or run \`hf auth login\`)`);
  }
  /** @param {string} repo */
  const repoDir = (repo) => path.join(cacheDir, `models--${repo.replace('/', '--')}`);
  /** @param {HubFile} f */
  const target = (f) => path.join(repoDir(f.repo), 'snapshots', f.rev, ...f.path.split('/'));
  let present = 0;
  let downloaded = 0;
  /** @type {Map<string, HubFile[]>} */
  const missing = new Map();
  for (const f of files) {
    if (f.ref) {
      await fs.mkdir(path.join(repoDir(f.repo), 'refs'), { recursive: true });
      await fs.writeFile(path.join(repoDir(f.repo), 'refs', f.ref), f.rev);
    }
    if (await exists(target(f))) { present += 1; continue; }
    const key = `${f.repo}@${f.rev}`;
    missing.set(key, [...(missing.get(key) || []), f]);
  }
  for (const group of missing.values()) {
    const { repo, rev } = group[0];
    /** @type {Record<string, string>} */
    const auth = token ? { Authorization: `Bearer ${token}` } : {};
    const infoRes = await fetchImpl(`https://huggingface.co/api/models/${repo}/paths-info/${rev}`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: group.map((f) => f.path) }),
    });
    if (!infoRes.ok) throw new Error(`paths-info for ${repo}@${rev} answered ${infoRes.status}`);
    const info = new Map((/** @type {any[]} */ (await infoRes.json())).map((e) => [e.path, e]));
    for (const f of group) {
      const meta = info.get(f.path);
      if (!meta) throw new Error(`${repo}@${rev} has no ${f.path}`);
      const dest = target(f);
      const part = `${dest}.incomplete`;
      await fs.mkdir(path.dirname(dest), { recursive: true });
      log(`downloading ${repo}/${f.path} (${meta.size} bytes)`);
      const res = await fetchImpl(`https://huggingface.co/${repo}/resolve/${rev}/${f.path}`, { headers: auth });
      if (!res.ok || !res.body) throw new Error(`download of ${repo}/${f.path} answered ${res.status}`);
      // LFS files carry a sha256; small files only their git blob id.
      const hash = meta.lfs ? crypto.createHash('sha256') : crypto.createHash('sha1').update(`blob ${meta.size}\0`);
      let size = 0;
      const tap = new Transform({
        transform(chunk, _enc, cb) { hash.update(chunk); size += chunk.length; cb(null, chunk); },
      });
      try {
        await pipeline(Readable.fromWeb(/** @type {any} */ (res.body)), tap, createWriteStream(part));
        const digest = hash.digest('hex');
        const want = meta.lfs ? meta.lfs.oid : meta.oid;
        if (size !== meta.size || digest !== want) {
          throw new Error(`refusing ${repo}/${f.path}: got ${size} bytes hash ${digest}, the hub says ${meta.size} bytes hash ${want}`);
        }
        await fs.rename(part, dest);
      } catch (err) {
        await fs.rm(part, { force: true });
        throw err;
      }
      downloaded += 1;
    }
  }
  return { present, downloaded };
}

/** @param {string} dir */
async function findExe(dir) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = await findExe(p);
      if (found) return found;
    } else if (entry.name === 'pocket-tts.exe') {
      return p;
    }
  }
  return null;
}

/**
 * @param {string[]} argv
 * @returns {{ dir: string | undefined, languages: string[], skipWeights: boolean }}
 */
export function parseArgs(argv) {
  /** @type {Record<string, string | true>} */
  const opt = {};
  for (const a of argv) {
    const [k, ...v] = a.replace(/^--/, '').split('=');
    opt[k] = v.length ? v.join('=') : true;
  }
  return {
    dir: typeof opt.dir === 'string' ? opt.dir : undefined,
    languages: typeof opt.languages === 'string' ? opt.languages.split(',').filter(Boolean) : [...POCKET_MODEL_IDS],
    skipWeights: opt['skip-weights'] === true,
  };
}

/** @param {string[]} argv */
async function main(argv) {
  const { dir, languages, skipWeights } = parseArgs(argv);
  const target = path.resolve(dir || path.join(CODE_ROOT, ...POCKET_INSTALL_DIR));
  if (process.platform !== 'win32') throw new Error('the pinned asset is the Windows x86-64 build');

  const url = `https://github.com/${POCKET_RELEASE.repo}/releases/download/${POCKET_RELEASE.tag}/${POCKET_RELEASE.asset}`;
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'pocket-tts-install-'));
  try {
    const zip = path.join(work, POCKET_RELEASE.asset);
    console.log(`downloading ${url}`);
    await download(url, zip);
    await assertSha256(zip, POCKET_RELEASE.sha256);
    console.log(`SHA256 matches the pin (${POCKET_RELEASE.sha256})`);

    const unpacked = path.join(work, 'unpacked');
    await run('powershell', ['-NoProfile', '-Command',
      `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${unpacked}' -Force`], { windowsHide: true });
    const exe = await findExe(unpacked);
    if (!exe) throw new Error(`no pocket-tts.exe inside ${POCKET_RELEASE.asset}`);

    await fs.mkdir(target, { recursive: true });
    const installed = path.join(target, 'pocket-tts.exe');
    await fs.copyFile(exe, installed);
    await fs.copyFile(path.join(path.dirname(exe), 'LICENSE'), path.join(target, 'LICENSE')).catch(() => {
      console.warn('note: the asset carried no LICENSE file next to the exe');
    });
    await checkPocketBinary(installed);
    console.log(`installed ${installed} (pocket-tts ${POCKET_RELEASE.version})`);

    if (!skipWeights) {
      const cacheDir = hfHubCacheDir(process.env, os.homedir());
      const { present, downloaded } = await prefetchWeights({
        files: pocketWeightFiles(languages), cacheDir, token: await hfToken(process.env, os.homedir()), log: console.log,
      });
      console.log(`weights in ${cacheDir}: ${downloaded} downloaded, ${present} already present`);
      for (const language of languages) {
        const wav = path.join(work, `ready-${language}.wav`);
        console.log(`checking ${language} loads ...`);
        await run(installed, ['generate', '--language', language, '--quantize', '--text', 'Ready.', '--output-path', wav, '-q'],
          { windowsHide: true, timeout: 600_000 });
        await fs.access(wav);
      }
      console.log(`weights load for: ${languages.join(', ')}`);
    }
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  exitOnHelp(USAGE);
  main(process.argv.slice(2)).catch((err) => {
    console.error(`install-pocket-tts: ${err.message}`);
    process.exit(1);
  });
}
