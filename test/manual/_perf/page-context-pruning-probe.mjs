/**
 * Read-only probe, two questions, one server boot:
 *
 *  A. Do DISABLED controls reach the block, and does the pruning rule keep them?
 *     FIRST RUN, 2026-08-02: zero disabled elements on any of six routes, because the
 *     vendored walker calls them non-interactive (dom_tree.js:840) -- so the "why is
 *     this greyed out" use case was structurally impossible, not merely pruned. That
 *     is fixed (`includeDisabled` + `isInformative` now counting `disabled`), and this
 *     probe is what confirms it: /settings went 231 -> 253 elements with 22 disabled
 *     admitted and none pruned. The line here that said `isInformative` excludes
 *     `disabled` was true when written and is now FALSE; it counts them.
 *  B. Does `looksLikeCredential` redact ordinary values? It now runs on every field of
 *     every route, and only /settings was ever read back -- a page whose values are all
 *     short numbers.
 *
 * Method: for each route take the REAL block from the chip (so the real pruning rule
 * applies, not a copy of it here) and a raw dehydrate of the same page, then diff by
 * element index. Nothing is asserted; this prints what is there.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PORT = Number(process.env.SMOKE_PORT || 3989);
const ORIGIN = `http://127.0.0.1:${PORT}`;

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-prune-probe-'));
const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-prune-ws-'));
fs.mkdirSync(path.join(wsRoot, 'docs'), { recursive: true });
fs.writeFileSync(path.join(wsRoot, 'README.md'), '# probe\n');
fs.writeFileSync(path.join(wsRoot, 'docs', 'notes.md'), '- one\n');

const child = spawn(process.execPath, [path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js')], {
  cwd: CODE_ROOT,
  env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), NODE_ENV: 'test' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', (d) => { log += d.toString(); });
child.stderr.on('data', (d) => { log += d.toString(); });

async function waitForServer(timeoutMs = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { if ((await fetch(`${ORIGIN}/api/status`)).ok) return; } catch { /* not up */ }
    if (child.exitCode !== null) throw new Error(`server exited\n${log.slice(-1500)}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`server did not start\n${log.slice(-1500)}`);
}

async function main() {
  await waitForServer();
  const ws = await (await fetch(`${ORIGIN}/api/workspaces`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'prune-probe', directory: wsRoot }),
  })).json();

  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript(() => localStorage.setItem('secretary-chat-panel-open', 'true'));

  const routes = ['/', '/tasks', '/settings', '/captures', '/files', `/workspaces/${ws.id}`];
  const prunedDisabled = [];
  const redacted = [];
  console.log('\nroute\ttotal\tin block\tpruned\tdisabled\tdisabled+pruned\tredacted');

  for (const route of routes) {
    const page = await context.newPage();
    await page.goto(`${ORIGIN}${route}`, { waitUntil: 'domcontentloaded' });
    await page.locator('aside[aria-label="Main navigation"]').first().waitFor({ timeout: 20000 });
    await page.waitForTimeout(2500);

    const raw = await page.evaluate(async () => {
      const ex = Array.from(document.querySelectorAll('[data-page-context-exclude]'));
      for (const el of ex) el.setAttribute('data-page-agent-ignore', 'true');
      try {
        // Must mirror the chip's options EXACTLY. includeDisabled changes the element
        // SET and therefore every index after the first disabled control, so a raw
        // capture without it is a different index space and the diff below is noise.
        return await window.__exsecaiDehydrate({
          maxElements: 300, includeState: true, accessibleNames: true, includeDisabled: true,
        });
      } finally { for (const el of ex) el.removeAttribute('data-page-agent-ignore'); }
    });

    await page.getByRole('button', { name: 'Attach current view' }).click();
    await page.waitForTimeout(1200);
    // The chat panel's OWN textarea, not `textarea`.first() -- a workspace route
    // renders the thread composer first, so the generic locator read an empty box and
    // reported every element on that route as pruned.
    const block = await page.locator('[data-page-context-exclude] textarea').first().inputValue();
    const inBlock = new Set([...block.matchAll(/^\[(\d+)\] </gm)].map((m) => Number(m[1])));

    const pruned = raw.elements.filter((e) => !inBlock.has(e.index));
    const disabled = raw.elements.filter((e) => e.state?.disabled);
    const lost = pruned.filter((e) => e.state?.disabled);
    const red = raw.elements.filter((e) => e.state?.redacted);
    for (const e of lost) prunedDisabled.push({ route, ...e, selector: e.selector });
    for (const e of red) redacted.push({ route, index: e.index, tag: e.tag, label: e.label, text: e.text, selector: e.selector });

    console.log([route, raw.count, inBlock.size, pruned.length, disabled.length, lost.length, red.length].join('\t'));
    await page.close();
  }

  console.log('\n=== A. DISABLED controls dropped by the pruning rule ===');
  if (!prunedDisabled.length) console.log('none on any probed route');
  for (const e of prunedDisabled) {
    console.log(`  ${e.route} [${e.index}] <${e.tag}> label=${JSON.stringify(e.label || '')} text=${JSON.stringify(e.text || '')} sel=${e.selector}`);
  }

  console.log('\n=== B. values redacted as credential-shaped (check for false positives) ===');
  if (!redacted.length) console.log('none on any probed route');
  for (const e of redacted) {
    console.log(`  ${e.route} [${e.index}] <${e.tag}> label=${JSON.stringify(e.label || '')} sel=${e.selector}`);
  }

  await context.close();
  await browser.close();
}

main()
  .catch((err) => { console.error('probe failed:', err); process.exitCode = 1; })
  .finally(() => { child.kill(); });
