/**
 * REAL CHROME test: change the model for the WHOLE council, and prove where it
 * actually lands.
 *
 * The council model is the middle tier of a three-tier cascade
 * (seat -> council -> Settings default). The client mirrors that resolution in
 * `council-cascade.ts` so the header can NAME the model that is deciding; the
 * server resolves it independently in `council-sessions.js#resolveModel`. Two
 * implementations of one rule is exactly the shape that drifts, so this checks
 * BOTH: what the header says, and what landed on disk.
 *
 * The seeded council has three seats on purpose -- one inheriting, one pinning
 * its own model, and one in the historical shape whose backend was ABSENT. That
 * last one is not padding: `normalizeSeat` turns an absent backend into a PINNED
 * 'pi' while leaving an absent model INHERITING, so the two fields of the same
 * cascade do not default the same way.
 *
 *   node test/manual/council-model-cascade-seed.mjs            # prints a root
 *   EXSECAI_DATA_DIR=$ROOT PORT=3993 node scripts/dashboard/server/index.js &
 *   node test/manual/council-model-cascade-browser-smoke.mjs http://127.0.0.1:3993
 */
import { chromium } from 'playwright';

const BASE = process.argv[2] || 'http://127.0.0.1:3993';

let failures = 0;
function check(cond, msg) {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond) failures += 1;
}

const api = async (p, init) => {
  const res = await fetch(`${BASE}${p}`, init);
  return res.json();
};

async function main() {
  const councils = await api('/api/councils');
  if (!councils.length) throw new Error('seed a council first');
  const id = councils[0].id;

  const browser = await chromium.launch({
    channel: 'chrome',                    // the bundled chromium is firewall-blocked here
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  const page = await (await browser.newContext()).newPage();
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  // Every write the page makes, so a silent no-op is distinguishable from a
  // failed request.
  const puts = [];
  page.on('response', (r) => {
    if (/\/api\/councils\//.test(r.url()) && r.request().method() === 'PUT') {
      puts.push({ url: r.url(), status: r.status() });
    }
  });

  await page.goto(`${BASE}/councils`, { waitUntil: 'domcontentloaded' });
  await page.getByText('Cascade Rig').first().waitFor({ timeout: 20000 });
  await page.getByText('Cascade Rig').first().click();
  await page.waitForTimeout(1500);

  // --- 1. the header names the tier it inherited from ----------------------
  console.log('\n1. before any change, the header names the tier:');
  const modelBtn = page.locator('button', { hasText: /^Model:/ }).first();
  await modelBtn.waitFor({ timeout: 15000 });
  const before = (await modelBtn.textContent())?.trim();
  console.log(`   header reads: "${before}"`);
  check(/Settings default/.test(before || ''),
    'with no council model it names the SETTINGS tier, not a bare "default"');

  // --- 2. change the model for the whole council --------------------------
  console.log('\n2. changing the model for the whole council:');
  // TWO clicks, not one, and this is the shape of the control rather than a
  // quirk of the test: the header button opens BackendModelControl's popover,
  // and inside it ModelPicker renders its OWN trigger that opens the actual
  // list. A single click leaves a popover open with nothing selectable in it.
  await modelBtn.click();
  await page.waitForTimeout(600);

  const pickerTrigger = page.locator('button', { hasText: 'Inherit the Settings default' }).first();
  await pickerTrigger.waitFor({ timeout: 10000 });
  await pickerTrigger.click();
  await page.waitForTimeout(600);

  const search = page.locator('input[placeholder="Search models..."]').first();
  const hasSearch = await search.isVisible().catch(() => false);
  console.log(`   model list open (search box visible): ${hasSearch}`);
  check(hasSearch, 'the model list opened');

  // Searching flattens the provider groups (every group renders expanded when
  // `search` is set), so the choice is deterministic instead of depending on
  // which provider happens to be first.
  await search.fill('Haiku 4.5');
  await page.waitForTimeout(700);
  const options = page.locator('button', { hasText: /Haiku 4\.5/ });
  const count = await options.count();
  console.log(`   matching model entries: ${count}`);
  if (!count) {
    check(false, 'the picker offered no model to choose');
    await browser.close();
    process.exit(1);
  }
  const chosenLabel = (await options.first().textContent())?.trim();
  await options.first().click();
  await page.waitForTimeout(1500);
  // The Pi path commits on selection; close the outer popover either way.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1500);

  console.log(`   chose: "${chosenLabel}"`);
  console.log(`   PUTs observed: ${JSON.stringify(puts)}`);
  check(puts.some(p => p.status === 200), 'the change reached the server (PUT 200)');

  // --- 3. what actually landed on disk ------------------------------------
  console.log('\n3. what the SERVER now holds:');
  const saved = await api(`/api/councils/${id}`);
  console.log(`   council.model = ${JSON.stringify(saved.model)}`);
  console.table(saved.panel.map(s => ({ label: s.label, model: s.model, backend: s.backend })));
  check(saved.model !== null, 'the council-level model was persisted');
  check(saved.panel[0].model === null,
    'the inheriting seat was NOT rewritten (it still inherits)');
  check(saved.panel[1].model === 'zen_bridge/seat-pinned-model',
    'the pinned seat kept its own model');

  // --- 4. the header and the seat rows agree with the server --------------
  console.log('\n4. what the UI says now:');
  const after = (await modelBtn.textContent())?.trim();
  console.log(`   header reads: "${after}"`);
  check(after !== before, 'the header moved off the Settings tier');
  check(/council/.test(after || ''), 'and it now names the COUNCIL tier');

  // Seat rows carry the resolution in their title attribute.
  const seatTitles = await page.locator('[title*="runs on"]').evaluateAll(
    els => els.map(e => e.getAttribute('title')));
  for (const t of seatTitles) console.log(`   seat: ${t}`);
  const inheritor = seatTitles.find(t => /^Inheritor/.test(t)) || '';
  const pinned = seatTitles.find(t => /^Pinned/.test(t)) || '';
  check(/\(council\)/.test(inheritor),
    'the inheriting seat reports the COUNCIL model');
  check(/seat-pinned-model/.test(pinned),
    'the pinned seat still reports its own');

  // --- 5. the SERVER's own resolver, on the record that was just saved ----
  //
  // The check that matters most. The header is the CLIENT's mirror of the
  // cascade; a run uses the server's. If those two ever disagree the dashboard
  // confidently names a model the council does not use.
  console.log('\n5. the server resolver on the saved record:');
  const { resolveModel } = await import(
    '../../scripts/dashboard/server/lib/council/council-sessions.js');
  const fakeSdk = { defaultModel: 'zen_bridge/settings-default-model', modelRegistry: {} };
  const parse = (spec) => spec;                 // identity: report the spec chosen
  for (const seat of saved.panel) {
    const r = resolveModel(seat, fakeSdk, parse, saved);
    console.log(`   ${seat.label.padEnd(10)} -> ${r.model}`);
  }
  const inheritorResolved = resolveModel(saved.panel[0], fakeSdk, parse, saved).model;
  check(inheritorResolved === saved.model,
    `the server resolves the inheriting seat to the COUNCIL model `
    + `(${inheritorResolved} vs council ${saved.model})`);

  // --- 6. the empty-string divergence, checked rather than assumed --------
  //
  // The client mirror tests truthiness (`if (seatModel)`) and the server uses
  // `??`. They agree on null and on a real spec; they disagree on '' -- the
  // server would take '' as the seat's answer, fail its own `if (spec)`, and
  // skip the council tier entirely. Reachable only if something writes an
  // empty string, so this reports whether the store normalizes it away.
  console.log('\n6. does an empty-string seat model normalize to null?');
  const putRes = await fetch(`${BASE}/api/councils/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...saved,
      panel: saved.panel.map((s, i) => (i === 0 ? { ...s, model: '' } : s)),
    }),
  });
  const afterEmpty = await api(`/api/councils/${id}`);
  const stored = afterEmpty.panel[0].model;
  console.log(`   PUT ${putRes.status}; seat 0 model stored as ${JSON.stringify(stored)}`);
  const resolvedEmpty = resolveModel(afterEmpty.panel[0], fakeSdk, parse, afterEmpty).model;
  console.log(`   server resolves that seat to: ${resolvedEmpty}`);
  console.log(`   council model is:             ${afterEmpty.model}`);
  if (stored === '') {
    check(resolvedEmpty === afterEmpty.model,
      'an empty-string seat model still inherits the council (server and client agree)');
  } else {
    check(true, `the store normalized '' to ${JSON.stringify(stored)}, so the divergence is unreachable`);
  }

  const realErrors = consoleErrors.filter(t => !/favicon|404/i.test(t));
  check(realErrors.length === 0, `no console errors${realErrors.length ? `: ${realErrors[0]}` : ''}`);

  await browser.close();
  if (failures) {
    console.log(`\n${failures} FAILED`);
    process.exit(1);
  }
  console.log('\nall checks passed');
}

main().catch((err) => { console.error('smoke failed:', err); process.exit(1); });
