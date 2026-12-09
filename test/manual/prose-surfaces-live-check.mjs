/**
 * LIVE check of the prose editor on EVERY surface that renders MarkdownEditor.
 *
 * The prose editor (CodeMirror 6) was verified only on /files. Twelve other
 * surfaces mount the same component through different containers, and a
 * CodeMirror view takes its height from its container -- so a surface can
 * mount the editor, render zero console errors, and still show the user a
 * sliver of nothing. That is measured here, in a real browser, per surface.
 *
 * For each surface it asserts, and screenshots:
 *   1. the prose editor mounted        (.cm-content exists, no Monaco)
 *   2. the document RENDERS            (a heading carries cm-h1/2/3 and is
 *                                       actually larger than body text)
 *   3. the editor is VISIBLE           (its box is at least MIN_EDITOR_PX tall)
 *   4. typing reaches the editor       (a marker appears in the document)
 *   5. zero console errors ON THAT SURFACE (attributed, not global)
 *
 * SAFETY: --spawn boots a throwaway server on a temp EXSECAI_DATA_DIR and every
 * fixture is seeded through the REST API of THAT server. Nothing here can touch
 * E:/ExSecAI-Data. Per the 2026-07-27 data-loss record, run it that way.
 *
 * INSTRUMENT VALIDATION: /files runs FIRST and is the control. It is the one
 * surface already known good, so if the control fails, the harness is at fault
 * and every later "BROKEN" is unsafe to believe. The summary says so.
 *
 * Usage:  node test/manual/prose-surfaces-live-check.mjs --spawn [--headed]
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHOT_DIR = path.join(CODE_ROOT, 'test/manual/_prose-surfaces');
const HEADED = process.argv.includes('--headed');
const SPAWN = process.argv.includes('--spawn');
const ONLY = (process.argv.find(a => a.startsWith('--only=')) || '').slice(7);
const PORT = Number(process.env.SMOKE_PORT || 3993);
const ORIGIN = SPAWN ? `http://127.0.0.1:${PORT}` : 'http://127.0.0.1:3001';

/** Below this a "mounted" editor is not something a user can type into. */
const MIN_EDITOR_PX = 80;

if (!SPAWN) {
  console.log('WARNING: running WITHOUT --spawn, against', ORIGIN,
    '\n         This seeds tasks/agents/workflows/loops into that server\'s data root.');
}

let child = null;
let dataRoot = null;
if (SPAWN) {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-prose-surfaces-'));
  child = spawn(process.execPath, [path.join(CODE_ROOT, 'scripts/dashboard/server/index.js')], {
    cwd: CODE_ROOT,
    env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => { /* server chatter, not ours */ });
  const t0 = Date.now();
  let up = false;
  while (Date.now() - t0 < 90000 && !up) {
    try { up = (await fetch(`${ORIGIN}/api/status`)).ok; } catch { /* not yet */ }
    if (!up) await new Promise(r => setTimeout(r, 500));
  }
  if (!up) { console.error('spawned server never came up'); process.exit(2); }
  console.log(`spawned server on ${ORIGIN}, data root ${dataRoot}\n`);
}

/* ------------------------------------------------------------------ */

const results = [];
let failed = 0;
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
};

const api = (p, init) => fetch(`${ORIGIN}${p}`, init);
const post = (p, body) => api(p, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const put = (p, body) => api(p, {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

const HEADING_DOC = (title) => `# ${title}\n\nA paragraph with **bold** words and \`code\`.\n\n## Second heading\n\n- [ ] a task item\n- another line\n\nlast line\n`;

const PRD_DOC = `# PRD: Prose Surface Check\n\n## Overview\n\nA PRD used only to make an editor appear.\n\n## User Stories\n\n### US-001: First story\nPriority: 1\n\n- [ ] Task one\n- [ ] Task two\n`;

const EVOLVE_DOC = `# Evolve: Prose Surface Check\n\n## Goal\n\nMake the editor appear so it can be looked at.\n\n## Evaluator\n\n\`node evaluate.js\`\n`;

/* ------------------------------------------------------------------ */
/* Seeding, all through the REST API of the server under test.        */

const seeded = {};
async function seed() {
  console.log('SEEDING');

  // A task. No project => TASKS/<name>.md, so the /tasks/:name route reaches it.
  const taskRes = await post('/api/tasks', {
    name: 'prose-surface-check',
    content: `# Prose Surface Check\n\nStatus: Pending\nPriority: Medium\n\n## Objective\n\nExist so a task detail page has something to render.\n\n- [ ] a checkbox\n`,
  });
  const task = await taskRes.json();
  seeded.taskName = task?.name || 'prose-surface-check.md';
  check('seed: task created', taskRes.status === 201, seeded.taskName);

  // A global agent role. This route BUILDS the markdown from fields; it does
  // not take a `content` blob, and it requires `role`.
  const agentRes = await post('/api/agents', {
    name: 'prose-check-agent',
    role: 'Exist so the agent editor has something to open.',
  });
  check('seed: agent created', agentRes.status === 201, String(agentRes.status));

  // A skill only needs to EXIST; skills resolve from app + global roots.
  // NOTE the shape: this route answers { skills: [...] }, not a bare array.
  const skillsBody = await (await api('/api/skills')).json();
  const skills = skillsBody?.skills || [];
  seeded.skillName = skills.length ? skills[0].name : null;
  check('seed: at least one skill is listed', !!seeded.skillName, seeded.skillName || 'none');

  // A workflow with no brief => skeleton phases + a branch PRD on disk.
  const wfRes = await post('/api/workflows', { name: 'Prose Surface Check' });
  const wf = await wfRes.json();
  seeded.wfId = wf?.id;
  check('seed: workflow created', wfRes.status === 201 && !!wf?.id, String(seeded.wfId));
  if (seeded.wfId) {
    await put(`/api/workflows/${seeded.wfId}/brief`, { content: HEADING_DOC('Project Brief') });
    await put(`/api/workflows/${seeded.wfId}/steering`, { content: HEADING_DOC('Steering') });
    await put(`/api/workflows/${seeded.wfId}/guardrails`, { content: HEADING_DOC('Guardrails') });
    await put(`/api/workflows/${seeded.wfId}/agents/analyst.md`, { content: HEADING_DOC('Analyst Persona') });
    const agents = await (await api(`/api/workflows/${seeded.wfId}/agents`)).json();
    check('seed: workflow persona listed', Array.isArray(agents) && agents.length > 0,
      Array.isArray(agents) ? agents.map(a => a.name).join(',') : 'not an array');
  }

  // Two ralph loops, in separate parent dirs (a loop refuses a parent that
  // already holds one), inside the throwaway data root.
  const loopBase = path.join(dataRoot || os.tmpdir(), 'RALPH-PROSE-CHECK');
  const prdRes = await post('/api/ralph-loops', {
    name: 'Prose PRD Loop',
    directory: path.join(loopBase, 'prd-loop', 'proj'),
    mode: 'prd',
    prdContent: PRD_DOC,
    maxIterations: 3,
  });
  const prdLoop = await prdRes.json();
  seeded.prdLoopId = prdLoop?.id;
  check('seed: PRD ralph loop created', prdRes.status === 201 && !!prdLoop?.id,
    prdLoop?.id || JSON.stringify(prdLoop).slice(0, 120));
  if (seeded.prdLoopId) {
    await put(`/api/ralph-loops/${seeded.prdLoopId}/steering`, { content: HEADING_DOC('Steering Directives') });
  }

  const evoRes = await post('/api/ralph-loops', {
    name: 'Prose Evolve Loop',
    directory: path.join(loopBase, 'evolve-loop', 'proj'),
    mode: 'evolve',
    evolveContent: EVOLVE_DOC,
    maxIterations: 3,
  });
  const evoLoop = await evoRes.json();
  seeded.evolveLoopId = evoLoop?.id;
  check('seed: evolve ralph loop created', evoRes.status === 201 && !!evoLoop?.id,
    evoLoop?.id || JSON.stringify(evoLoop).slice(0, 120));

  // A markdown file for the /files control.
  seeded.filePath = 'TMP/_prose-surfaces-control.md';
  const mk = await post('/api/files/create', {
    path: seeded.filePath, type: 'file', content: HEADING_DOC('Control Document'),
  });
  check('seed: control file created', mk.ok, seeded.filePath);

  // NEGATIVE control: mixed line endings, which prose is DESIGNED to refuse.
  seeded.mixedPath = 'TMP/_prose-surfaces-mixed.md';
  const mkMixed = await post('/api/files/create', {
    path: seeded.mixedPath, type: 'file', content: '# Mixed\r\n\r\nsecond\nthird\r\n',
  });
  check('seed: mixed-endings file created', mkMixed.ok, seeded.mixedPath);

  // Memory needs at least one markdown file for its tabs to have content.
  const mem = await (await api('/api/memory')).json();
  seeded.memoryFile = Array.isArray(mem) ? mem.find(f => f.name.endsWith('.md'))?.name : null;
  if (!seeded.memoryFile) {
    await post('/api/files/create', { path: 'MEMORY/core.md', type: 'file', content: HEADING_DOC('Core Memory') });
    const mem2 = await (await api('/api/memory')).json();
    seeded.memoryFile = Array.isArray(mem2) ? mem2.find(f => f.name.endsWith('.md'))?.name : null;
  }
  check('seed: a memory markdown file exists', !!seeded.memoryFile, seeded.memoryFile || 'none');

  console.log('');
}

/* ------------------------------------------------------------------ */

let browser = null;
let page = null;
let consoleErrors = [];

/**
 * The five assertions, run against whatever is on screen now.
 * `scope` narrows to one editor when a surface holds more than one.
 */
async function proseChecks(label, { scope = null, expectHeading = true } = {}) {
  const root = scope ? page.locator(scope) : page.locator('body');
  const errorsBefore = consoleErrors.length;
  const outcome = { name: label, verdict: 'BROKEN', notes: [] };

  const cmCount = await root.locator('.cm-content').count();
  const monacoCount = await root.locator('.monaco-editor').count();
  check(`${label}: prose editor mounted`, cmCount > 0,
    `.cm-content=${cmCount} .monaco-editor=${monacoCount}`);
  if (cmCount === 0) {
    outcome.notes.push('no .cm-content');
    // Report the console BEFORE giving up: a surface that fails to mount at
    // all is exactly the one whose errors matter, and returning early used to
    // throw them away.
    const errs = consoleErrors.slice(errorsBefore);
    check(`${label}: no console errors`, errs.length === 0, errs.slice(0, 3).join(' | '));
    if (errs.length) outcome.notes.push(`${errs.length} console error(s): ${errs[0].slice(0, 160)}`);
    const overlays = await page.locator('.fixed.inset-0').count();
    outcome.notes.push(`${overlays} full-screen overlay(s) on the page`);
    return outcome;
  }

  const editor = root.locator('.cm-editor').first();
  const box = await editor.boundingBox();
  const h = box ? Math.round(box.height) : 0;
  const tallEnough = h >= MIN_EDITOR_PX;
  check(`${label}: editor is visible (>= ${MIN_EDITOR_PX}px tall)`, tallEnough, `${h}px tall`);
  if (!tallEnough) outcome.notes.push(`editor box is ${h}px tall`);

  if (expectHeading) {
    const heading = root.locator('.cm-h1, .cm-h2, .cm-h3').first();
    const hasHeading = await heading.count() > 0;
    check(`${label}: a heading is styled as a heading`, hasHeading);
    if (!hasHeading) outcome.notes.push('no cm-h1/h2/h3 in the document');
    else {
      const size = await heading.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
      const body = await root.locator('.cm-content').first()
        .evaluate(el => parseFloat(getComputedStyle(el).fontSize));
      const bigger = size > body * 1.1;
      check(`${label}: and is bigger than body text`, bigger, `${size}px vs ${body}px`);
      if (!bigger) outcome.notes.push(`heading ${size}px vs body ${body}px`);
    }
  }

  // Typing. Click into the document, go to the end, type a marker.
  const marker = 'ZQX' + Math.floor(Math.random() * 1e6);
  let typed = false;
  try {
    await root.locator('.cm-content').first().click({ timeout: 5000 });
    await page.keyboard.press('Control+End');
    await page.keyboard.type(marker, { delay: 10 });
    await page.waitForTimeout(400);
    const text = await root.locator('.cm-content').first().innerText();
    typed = text.includes(marker);
  } catch (err) {
    outcome.notes.push(`typing threw: ${String(err).slice(0, 80)}`);
  }
  check(`${label}: typing reaches the editor`, typed, typed ? '' : `marker ${marker} not in document`);
  if (!typed) outcome.notes.push('typing did not reach the editor');

  const newErrors = consoleErrors.slice(errorsBefore);
  check(`${label}: no console errors`, newErrors.length === 0, newErrors.slice(0, 2).join(' | '));
  if (newErrors.length) outcome.notes.push(`${newErrors.length} console error(s): ${newErrors[0].slice(0, 100)}`);

  outcome.verdict = outcome.notes.length === 0 ? 'WORKS' : 'BROKEN';
  outcome.height = h;
  return outcome;
}

async function shot(slug) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOT_DIR, `${slug}.png`), fullPage: false });
}

/** Wait for a prose editor (or give up) after a navigation. */
async function settle(scope = null) {
  const sel = scope ? `${scope} .cm-content` : '.cm-content';
  await page.waitForSelector(sel, { timeout: 20000 }).catch(() => { /* reported by the check */ });
  await page.waitForTimeout(900);
}

/* ------------------------------------------------------------------ */
/* The surfaces. `go` navigates; anything it throws makes the surface  */
/* UNREACHABLE with that reason, rather than a false BROKEN.           */

function surfaces() {
  return [
    {
      slug: 'files-control',
      name: '/files  (CONTROL -- known good)',
      go: async () => {
        await page.goto(`${ORIGIN}/files?path=${encodeURIComponent(seeded.filePath)}`,
          { waitUntil: 'domcontentloaded' });
        await settle();
      },
    },
    {
      slug: 'task-new',
      name: '/tasks/new  (NewTaskPage)',
      go: async () => {
        await page.goto(`${ORIGIN}/tasks/new`, { waitUntil: 'domcontentloaded' });
        await settle();
      },
      // A brand-new task starts from a template; a heading may or may not be there.
      expectHeading: false,
    },
    {
      slug: 'task-detail',
      name: '/tasks/<name>  (TaskContentEditor)',
      go: async () => {
        await page.goto(`${ORIGIN}/tasks/${encodeURIComponent(seeded.taskName)}`,
          { waitUntil: 'domcontentloaded' });
        await settle();
      },
    },
    {
      slug: 'agent-modal',
      name: 'Agents page -> agent editor modal',
      go: async () => {
        await page.goto(`${ORIGIN}/agents`, { waitUntil: 'domcontentloaded' });
        // The whole card is the edit affordance. Any agent will do -- this is
        // about the editor, not about which role is in it.
        const card = page.locator('[data-nav-index="0"]').first();
        await card.waitFor({ timeout: 30000 });
        await card.click();
        await settle();
      },
    },
    {
      slug: 'skill-modal',
      name: 'Skills page -> skill editor modal',
      go: async () => {
        if (!seeded.skillName) throw new Error('no skill is listed by /api/skills');
        await page.goto(`${ORIGIN}/skills`, { waitUntil: 'domcontentloaded' });
        const card = page.locator('[data-nav-index="0"]').first();
        await card.waitFor({ timeout: 20000 });
        await card.click();
        await settle();
      },
    },
    {
      slug: 'workflow-brief',
      name: '/workflows -> Brief tab',
      go: async () => {
        await page.goto(`${ORIGIN}/workflows/${seeded.wfId}`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: 'Brief', exact: true }).first().click({ timeout: 30000 });
        await settle();
      },
    },
    {
      slug: 'workflow-steering',
      name: '/workflows -> Steering tab',
      go: async () => {
        await page.goto(`${ORIGIN}/workflows/${seeded.wfId}`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: 'Steering', exact: true }).first().click({ timeout: 30000 });
        await settle();
      },
    },
    {
      slug: 'workflow-guardrails',
      name: '/workflows -> Guardrails tab',
      go: async () => {
        await page.goto(`${ORIGIN}/workflows/${seeded.wfId}`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: 'Guardrails', exact: true }).first().click({ timeout: 30000 });
        await settle();
      },
    },
    {
      slug: 'workflow-agents',
      name: '/workflows -> Agents tab (persona card)',
      go: async () => {
        await page.goto(`${ORIGIN}/workflows/${seeded.wfId}`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: 'Agents', exact: true }).first().click({ timeout: 30000 });
        await settle();
      },
    },
    {
      slug: 'workflow-prds',
      name: '/workflows -> PRDs tab (branch PRD card)',
      go: async () => {
        await page.goto(`${ORIGIN}/workflows/${seeded.wfId}`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: 'PRDs', exact: true }).first().click({ timeout: 30000 });
        await settle();
      },
    },
    {
      slug: 'ralph-prd',
      name: 'Ralph loop -> PRD tab',
      go: async () => {
        await page.goto(`${ORIGIN}/ralph-loops/${seeded.prdLoopId}`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: 'PRD', exact: true }).first().click({ timeout: 30000 });
        // The tab opens on a READ-ONLY story list; the editor is behind Edit.
        // Not the Configuration panel's own Edit, hence .last().
        await page.getByRole('button', { name: 'Edit', exact: true }).last().click({ timeout: 10000 });
        await settle();
      },
    },
    {
      slug: 'ralph-steering',
      name: 'Ralph loop -> Steering tab',
      go: async () => {
        await page.goto(`${ORIGIN}/ralph-loops/${seeded.prdLoopId}`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: 'Steering', exact: true }).first().click({ timeout: 30000 });
        await settle();
      },
    },
    {
      slug: 'ralph-evolve',
      name: 'Ralph loop -> Evolve tab',
      go: async () => {
        await page.goto(`${ORIGIN}/ralph-loops/${seeded.evolveLoopId}`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: 'Evolve', exact: true }).first().click({ timeout: 30000 });
        await page.getByRole('button', { name: 'Edit', exact: true }).last().click({ timeout: 10000 });
        await settle();
      },
    },
    {
      slug: 'ralph-new-loop',
      name: 'Ralph -> New Loop flow (PRD editor step)',
      go: async () => {
        await page.goto(`${ORIGIN}/ralph-loops`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: /New Loop/i }).first().click({ timeout: 30000 });
        // Scoped to the dialog: the page behind it has a search box that would
        // otherwise swallow the first fill(), which is what happened at first.
        const modal = page.locator('div.glass', { has: page.getByText('New Ralph Loop') }).last();
        await modal.getByText('PRD Loop', { exact: true }).click({ timeout: 10000 });
        await modal.locator('input').first().fill('Prose New Loop');
        await modal.locator('input').nth(1).fill(path.join(dataRoot || os.tmpdir(), 'RALPH-NEW-PROSE'));
        await modal.getByRole('button', { name: /Next: Choose PRD/i }).click({ timeout: 10000 });
        await modal.getByText('Blank Template', { exact: true }).click({ timeout: 10000 });
        await settle();
      },
      /**
       * The blank PRD template ships the line
       *     ### US-001: First story [Priority: 1]
       * and ralph's PRD parser reads those SQUARE BRACKETS. lezer-markdown
       * parses `[...]` as a Link, and ProseEditor hides LinkMark as pure
       * syntax -- so prose mode makes machine-load-bearing characters
       * INVISIBLE in the app's own starter document. This check asserts they
       * are still on screen; today it FAILS, and that failure is the point.
       */
      extra: async (label) => {
        const line = page.locator('.cm-line').filter({ hasText: 'US-001' }).first();
        const shown = (await line.count()) ? await line.innerText() : '';
        check(`${label}: the [Priority: 1] brackets the PRD parser reads stay visible`,
          shown.includes('[') && shown.includes(']'),
          `on screen: ${JSON.stringify(shown)}`);
      },
    },
    {
      slug: 'file-preview-modal',
      name: 'FilePreviewModal (ralph Files tab -> prd.md)',
      go: async () => {
        await page.goto(`${ORIGIN}/ralph-loops/${seeded.prdLoopId}`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: 'Files', exact: true }).first().click({ timeout: 30000 });
        // Two traps here, both of which made this look like a broken surface.
        // The Configuration panel ALSO renders the text "prd.md" (PRD File),
        // and the file tree loads asynchronously -- so a plain getByText().last()
        // resolves to that static label while the tree is still empty, and
        // clicking a label does nothing. Wait for the TREE ROW itself.
        const row = page.locator('div.cursor-pointer').filter({ hasText: /^prd\.md$/ }).last();
        await row.waitFor({ timeout: 20000 });
        await row.click();
        await settle();
      },
    },
    {
      slug: 'memory-files',
      name: '/memory -> memory file tab',
      go: async () => {
        await page.goto(`${ORIGIN}/memory`, { waitUntil: 'domcontentloaded' });
        await settle();
      },
    },
  ];
}

/* ------------------------------------------------------------------ */

const report = [];
let negativeControlOk = null;
try {
  check('dashboard is answering', (await api('/api/status')).ok, ORIGIN);
  await seed();

  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } });
  page = await ctx.newPage();
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push(String(e)));

  /* ---- NEGATIVE CONTROL: can the mount check even go red? ----
     A green board proves nothing unless the same assertion can fail. This
     opens a file prose is designed to REFUSE (mixed line endings): the
     surface must fall back to the raw editor. If this reports prose, the
     harness cannot tell CodeMirror from Monaco and every WORKS below is
     meaningless. */
  if (!ONLY) {
    console.log('\n--- NEGATIVE CONTROL: mixed line endings must NOT open in prose');
    await page.goto(`${ORIGIN}/files?path=${encodeURIComponent(seeded.mixedPath)}`,
      { waitUntil: 'domcontentloaded' });
    // Anchor on the REFUSAL BANNER, not on Monaco: Monaco is a lazy chunk and
    // waiting for it made this check flaky (it failed once purely on a slow
    // cold load, which would have discredited a run that was fine).
    const banner = page.getByRole('status').filter({ hasText: /mixes line endings/i });
    await banner.first().waitFor({ timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(500);
    const cm = await page.locator('.cm-content').count();
    const mono = await page.locator('.monaco-editor').count();
    const said = await banner.count();
    negativeControlOk = cm === 0 && said > 0;
    check('negative control: refused file opens in SOURCE, not prose', negativeControlOk,
      `.cm-content=${cm} .monaco-editor=${mono} refusal-banner=${said}`);
    await shot('negative-control-mixed-endings');
  }

  for (const s of surfaces()) {
    if (ONLY && !s.slug.includes(ONLY)) continue;
    console.log(`\n--- ${s.name}`);
    try {
      await s.go();
    } catch (err) {
      const why = String(err).split('\n')[0].slice(0, 160);
      console.log(`  UNREACHABLE -- ${why}`);
      report.push({ name: s.name, verdict: 'UNREACHABLE', notes: [why] });
      await shot(`${s.slug}-unreachable`).catch(() => {});
      failed++;
      continue;
    }
    const outcome = await proseChecks(s.name, { scope: s.scope, expectHeading: s.expectHeading !== false });
    if (s.extra) {
      const before = failed;
      await s.extra(s.name);
      if (failed > before) {
        outcome.notes.push('a surface-specific check failed (see above)');
        outcome.verdict = 'BROKEN';
      }
    }
    await shot(s.slug);
    report.push(outcome);
  }
} catch (err) {
  check('harness completed', false, String(err).slice(0, 300));
} finally {
  if (browser) await browser.close().catch(() => {});
  if (child) try { child.kill(); } catch { /* gone */ }
  if (dataRoot) {
    await new Promise(r => setTimeout(r, 800));
    try { fs.rmSync(dataRoot, { recursive: true, force: true }); } catch { /* locked, it is a temp dir */ }
  }
}

/* ------------------------------------------------------------------ */

const control = report.find(r => r.name.includes('CONTROL'));
console.log('\n================ PER-SURFACE ================');
for (const r of report) {
  const h = r.height !== undefined ? ` [${r.height}px]` : '';
  console.log(`${r.verdict.padEnd(12)} ${r.name}${h}${r.notes.length ? '  :: ' + r.notes.join('; ') : ''}`);
}
console.log('============================================');
if (!control) {
  console.log('\nNO CONTROL RESULT -- the harness never reached /files, so nothing above is trustworthy.');
} else if (control.verdict !== 'WORKS') {
  console.log('\nCONTROL FAILED. /files is the known-good surface, so the HARNESS is the prime suspect,'
    + '\nnot the surfaces below it. Do not report these as product defects until the control passes.');
} else if (negativeControlOk === false) {
  console.log('\nNEGATIVE CONTROL FAILED. The mount assertion cannot tell prose from source,'
    + '\nso every WORKS above is unproven. Fix the harness before believing any of it.');
} else {
  console.log('\nControl passed: the assertions above can pass. Negative control '
    + (negativeControlOk === null ? 'SKIPPED (--only)' : 'passed: they can also fail.')
    + '\nSo a verdict above is about that surface, not about the harness.');
}
console.log(`\n${results.filter(r => r.ok).length}/${results.length} checks passed`);
console.log(`screenshots: ${SHOT_DIR}`);
process.exit(failed ? 1 : 0);
