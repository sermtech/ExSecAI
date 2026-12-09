/**
 * END-TO-END smoke for agent voice routing (phases 1-5).
 *
 * Unit tests prove each piece. They cannot prove the CHAIN delivers: config UI
 * -> voice.json -> cue render -> matcher -> routed delivery -> the workspace
 * agent's transcript. A capability behind a missing control is this codebase's
 * most-repeated defect, so the control has to be driven for real.
 *
 * Runs against a THROWAWAY data root on a spare port. Never the live one.
 *
 *   node test/manual/voice-routing-e2e.mjs --port 3199
 */
import { chromium } from 'playwright';

const portArg = process.argv.indexOf('--port');
const PORT = portArg > 0 ? process.argv[portArg + 1] : '3199';
const BASE = `http://127.0.0.1:${PORT}`;

const issues = [];
const note = (area, detail) => { issues.push({ area, detail }); console.log(`ISSUE  [${area}] ${detail}`); };
const ok = (name) => console.log(`pass   ${name}`);

const api = async (path, init) => {
  const res = await fetch(`${BASE}${path}`, init);
  const text = await res.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body };
};

// ---------------------------------------------------------------- API layer

async function apiChecks() {
  // 1. routing defaults
  let r = await api('/api/voice');
  if (r.body?.routing?.mode !== 'single') note('config', `routing.mode default is ${r.body?.routing?.mode}, expected single`);
  else ok('routing defaults to single');

  // 2. a dead workspace id must be refused
  r = await api('/api/voice', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ routing: { mode: 'multi', agents: [{ phrase: 'agent ghost', workspaceId: 'fw-nope' }] } }),
  });
  if (r.status !== 400) note('config', `dead workspaceId accepted with ${r.status}; expected 400`);
  else ok('dead workspaceId refused with 400');

  // 3. multi with an empty roster must be refused
  r = await api('/api/voice', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ routing: { mode: 'multi', agents: [] } }),
  });
  if (r.status !== 400) note('config', `multi+empty roster accepted with ${r.status}; expected 400`);
  else ok('multi with empty roster refused');

  // 4. a call phrase containing an end phrase must be refused
  r = await api('/api/voice', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ routing: { mode: 'multi', agents: [{ phrase: 'agent send it', workspaceId: 'fw-e2ework' }] } }),
  });
  if (r.status !== 400) note('config', `call phrase containing an end phrase accepted with ${r.status}`);
  else ok('call phrase containing an end phrase refused');

  // 5. a valid roster saves
  r = await api('/api/voice', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      routing: {
        mode: 'multi',
        agents: [
          { phrase: 'agent work', workspaceId: 'fw-e2ework' },
          { phrase: 'agent personal', workspaceId: 'fw-e2epers' },
        ],
      },
    }),
  });
  if (r.status !== 200) note('config', `valid roster rejected: ${r.status} ${JSON.stringify(r.body)}`);
  else ok('valid roster saved');

  // 6. cue lines render to disk and appear in the manifest
  r = await api('/api/voice', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      routing: {
        mode: 'multi',
        agents: [
          { phrase: 'agent work', workspaceId: 'fw-e2ework' },
          { phrase: 'agent personal', workspaceId: 'fw-e2epers' },
        ],
        cues: { sent: ['Sent to {agent}.', 'On its way to {agent}.'], cancelled: ['Nothing was named.'], replyFinished: [] },
      },
    }),
  });
  if (r.status !== 200) note('cues', `saving cue lines failed: ${r.status} ${JSON.stringify(r.body)}`);

  // rendering is async off the response; poll
  let manifest = null;
  for (let i = 0; i < 40; i++) {
    const m = await api('/api/voice/cues');
    manifest = m.body;
    const total = Object.values(manifest?.stages || {}).flatMap((byAgent) => Object.values(byAgent)).flat().length;
    if (total > 0) break;
    await new Promise((res) => setTimeout(res, 500));
  }
  const rendered = Object.values(manifest?.stages || {}).flatMap((b) => Object.values(b)).flat();
  if (rendered.length === 0) {
    note('cues', `no cue audio rendered after 20s; manifest=${JSON.stringify(manifest)}`);
  } else {
    ok(`cue audio rendered (${rendered.length} files)`);
    const probe = await fetch(`${BASE}/api/voice/cues/${rendered[0]}`);
    if (!probe.ok) note('cues', `rendered cue file 404s: ${rendered[0]} -> ${probe.status}`);
    else {
      const buf = Buffer.from(await probe.arrayBuffer());
      if (buf.slice(0, 4).toString() !== 'RIFF') note('cues', 'served cue is not a RIFF/WAVE file');
      else ok('cue file serves as playable WAV');
    }
  }

  // 7. traversal must be refused
  const trav = await fetch(`${BASE}/api/voice/cues/..%2F..%2Fvoice.json`);
  if (trav.status === 200) note('security', 'cue file route served a traversal path');
  else ok('cue route refuses traversal');

  // 8. a wake-word cue line must be refused (self-wake loop)
  r = await api('/api/voice', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ routing: { cues: { sent: ['Hey Jarvis has it.'] } } }),
  });
  if (r.status !== 400) note('cues', `cue containing the wake word accepted with ${r.status}`);
  else ok('cue containing the wake word refused');
}

// ---------------------------------------------------------------- UI layer

async function uiChecks() {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));

  try {
    await page.goto(`${BASE}/settings`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(3000);

    // Open the panel by its REAL control. An earlier version of this smoke
    // clicked getByText(/voice/i).first(), which matched a text node, never
    // opened the modal, and then reported the editor "missing" -- a test
    // artifact that looked exactly like a product bug.
    const opener = page.locator('button, [role="button"]').filter({ hasText: /voice/i }).first();
    if (await opener.count() === 0) {
      note('ui', 'no Voice settings control on the Settings page');
    } else {
      await opener.click();
      await page.waitForTimeout(2500);
    }

    const dialog = page.locator('[role="dialog"]');
    if (await dialog.count() === 0) {
      note('ui', 'the Voice settings modal did not open');
    } else {
      for (const [label, loc] of [
        ['Agents section', dialog.getByText(/^Agents$/)],
        ['Addressing control', dialog.getByText(/Addressing/i)],
        ['Add agent button', page.getByRole('button', { name: /add agent/i })],
        ['call phrase input', page.getByPlaceholder(/call phrase/i)],
        ['saved roster row', page.getByText('agent work')],
      ]) {
        if (await loc.count() === 0) note('ui', `${label} not rendered in the voice panel`);
        else ok(`${label} renders`);
      }
      // The cue editor is what the owner could not find at all.
      const cueInputs = await page.getByPlaceholder(/cue|line|say/i).count();
      const cueStages = await dialog.getByText(/reply finished|cancelled|sent/i).count();
      if (cueInputs === 0 && cueStages === 0) {
        note('ui', 'no cue phrase editor in the voice panel -- routing.cues is API-only');
      } else ok('cue phrase editor renders');
    }

    if (consoleErrors.length) {
      note('ui', `console errors on the settings page: ${consoleErrors.slice(0, 3).join(' | ')}`);
    }
  } catch (err) {
    note('ui', `settings page drive failed: ${err.message}`);
  }

  // The chat window: does anything expose the rostered agents?
  try {
    const errs2 = [];
    page.on('pageerror', (e) => errs2.push(e.message));
    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(3000);
    const bodyText = await page.textContent('body').catch(() => '');
    if (bodyText && /agent work/i.test(bodyText)) ok('roster surfaced somewhere on the main shell');
    else note('ui', 'main shell exposes no way to see or switch to a rostered agent (no switcher shipped)');
  } catch (err) {
    note('ui', `main shell drive failed: ${err.message}`);
  }

  await browser.close();
}

// ------------------------------------------------------------ delivery path

async function deliveryChecks() {
  // The matcher + finalize helper, over the REAL config the server just stored.
  const { finalizeRoutedTranscript } = await import('../../scripts/core/voice-routing.js');
  const cfg = (await api('/api/voice')).body;
  const routing = cfg.routing;
  const endPhrases = cfg.endpoint.phrases;

  const cases = [
    ['Jarvis, agent work refactor the parser send it', 'fw-e2ework', 'refactor the parser'],
    ['agent personal remind me tomorrow send it', 'fw-e2epers', 'remind me tomorrow'],
    ['Okay, agent work check the deploy over to you', 'fw-e2ework', 'check the deploy'],
  ];
  for (const [text, wantWs, wantText] of cases) {
    const out = finalizeRoutedTranscript(text, { routing, endpointMode: 'endword', endPhrases });
    if (out.target?.workspaceId !== wantWs) {
      note('routing', `"${text}" routed to ${out.target?.workspaceId ?? 'NOTHING'}, expected ${wantWs}`);
    } else if (out.text !== wantText) {
      note('routing', `"${text}" delivered text "${out.text}", expected "${wantText}"`);
    } else ok(`routes: "${text.slice(0, 32)}..."`);
  }

  const unaddressed = finalizeRoutedTranscript('just do the thing send it', {
    routing, endpointMode: 'endword', endPhrases,
  });
  if (unaddressed.cancelled !== 'no_address') note('routing', 'an unaddressed turn was NOT cancelled in multi mode');
  else ok('unaddressed turn cancels');
}

// -------------------------------------------------------------------- drive

console.log(`\n=== voice routing e2e against ${BASE} ===\n`);
await apiChecks();
await deliveryChecks();
await uiChecks();

console.log(`\n=== ${issues.length} issue(s) ===`);
for (const i of issues) console.log(`  [${i.area}] ${i.detail}`);
process.exit(0);
