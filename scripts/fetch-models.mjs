/**
 * fetch-models -- download the ML model binaries listed in install/models.lock.json.
 * The public release does not carry them; each is fetched at install time and pinned by
 * SHA-256 and byte size. A missing or wrong file is downloaded to a temp name, verified,
 * then renamed into place; a mismatch leaves nothing at the target path.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { exitOnHelp } from './core/cli-help.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const USAGE = `usage: node scripts/fetch-models.mjs [--check] [--lock=<file>] [--root=<dir>]
  Download every model in the lock file that is missing or has the wrong SHA-256, verify
  SHA-256 and size, and rename it into place. Files already correct are left alone.
  --check        verify only: download nothing, write nothing; exit 1 if any file is missing or wrong.
  --lock=<file>  lock file (default install/models.lock.json beside this checkout).
  --root=<dir>   directory the lock's relative paths resolve against (default: this checkout).
  Exit 0: all models present and verified. Exit 1: missing (--check), download failed or hash/size mismatch.
  Exit 2: usage mistake.`;

const args = process.argv.slice(2);
exitOnHelp(USAGE, args);

const usageError = (msg) => {
  process.stderr.write(`${msg}\n${USAGE}\n`);
  process.exit(2);
};
const fail = (msg) => {
  process.stderr.write(`fetch-models: ${msg}\n`);
  process.exit(1);
};

let check = false;
let lockFile = path.join(HERE, '..', 'install', 'models.lock.json');
let root = path.join(HERE, '..');
for (const a of args) {
  if (a === '--check') check = true;
  else if (a.startsWith('--lock=') && a.length > 7) lockFile = a.slice(7);
  else if (a.startsWith('--root=') && a.length > 7) root = a.slice(7);
  else usageError(`unknown argument: ${a}`);
}

let lock;
try {
  lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
} catch (err) {
  fail(`cannot read lock file ${lockFile}: ${err.message}`);
}
if (!Array.isArray(lock)) fail(`${lockFile} must be a JSON array`);
for (const e of lock) {
  if (!e || typeof e.path !== 'string' || typeof e.url !== 'string' || !/^[0-9a-f]{64}$/.test(e.sha256) || !Number.isInteger(e.bytes)) {
    fail(`bad lock entry: ${JSON.stringify(e)}`);
  }
  const rel = path.normalize(e.path);
  if (path.isAbsolute(rel) || rel.startsWith('..')) fail(`lock path escapes the root: ${e.path}`);
}

const sha256Of = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const isGood = (file, e) => fs.existsSync(file) && fs.statSync(file).size === e.bytes && sha256Of(file) === e.sha256;

const bad = [];
for (const e of lock) {
  const target = path.join(root, e.path);
  if (isGood(target, e)) { process.stdout.write(`ok       ${e.path}\n`); continue; }
  if (check) { bad.push(e.path); process.stdout.write(`MISSING/BAD ${e.path}\n`); continue; }

  process.stdout.write(`fetching  ${e.path} <- ${e.url}\n`);
  const res = await fetch(e.url, { redirect: 'follow' }).catch((err) => fail(`${e.path}: download failed: ${err.message}`));
  if (!res.ok) fail(`${e.path}: download failed: HTTP ${res.status} from ${e.url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length !== e.bytes) fail(`${e.path}: size mismatch: expected ${e.bytes} bytes, got ${buf.length} from ${e.url}`);
  const got = crypto.createHash('sha256').update(buf).digest('hex');
  if (got !== e.sha256) fail(`${e.path}: sha256 mismatch: expected ${e.sha256}, got ${got} from ${e.url}`);

  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.part-${process.pid}`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, target);
  process.stdout.write(`verified ${e.path}\n`);
}
if (bad.length) fail(`${bad.length} model file(s) missing or wrong: ${bad.join(', ')}. Run: node scripts/fetch-models.mjs`);
