/**
 * E2E for the voice ACTION TABLE controls in the Voice settings panel.
 *
 * Everything here is something a jsdom unit test CANNOT see. The unit suite
 * proves these controls render and call the right handlers; this proves a
 * person can actually reach them. Three incidents in this repo are the reason:
 * the chat switcher rendered and was clipped unclickable inside an
 * overflow-hidden group, the settings panel could not be scrolled at all, and
 * a dropdown ran 16px off the bottom of the viewport while every computed style
 * said visible.
 *
 * So every interactive assertion checks elementFromPoint at the control's
 * centre BEFORE clicking, and clicks WITHOUT force -- a forced click proves
 * only that the DOM node exists.
 *
 * Run against a dashboard on a THROWAWAY data root (it PUTs voice config):
 *   node test/manual/_voice-action-table-e2e.mjs --port 3196
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = process.argv[process.argv.indexOf('--port') + 1] || '3196';
const BASE = `http://127.0.0.1:${PORT}`;
const ART = join(dirname(fileURLToPath(import.meta.url)), '_artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0;
const check = (cond, msg) => {
  console.log(`${cond ? 'PASS ' : 'FAIL '} ${msg}`);
  if (!cond) failures += 1;
};

const api = async (path, init) => {
  const r = await fetch(`${BASE}${path}`, init);
  return r.json();
};

// A roster with one route row, so the bulk-add has exactly one rostered
// workspace to work from and its idempotence is observable.
// The workspace id is MINTED by the server, not chosen: PUT /api/voice refuses
// a roster row naming a workspace that does not exist (verified -- an invented
// id 400s and leaves routing in single mode, which silently renders no table at
// all and made every check below fail for the wrong reason on the first run).
async function seedWorkspace() {
  const list = await api('/api/workspaces');
  const rows = Array.isArray(list) ? list : (list?.workspaces ?? []);
  const found = rows.find((w) => w.name === 'E2E Work');
  if (found) return found.id;
  const made = await api('/api/workspaces', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'E2E Work', directory: process.env.E2E_WS_DIR }),
  });
  return made?.id ?? null;
}

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const p = await ctx.newPage();
const pageErrors = [];
p.on('pageerror', (e) => pageErrors.push(e.message));

/** elementFromPoint at the control's centre must resolve to it or a child. */
async function hittable(locator, name) {
  const box = await locator.boundingBox();
  if (!box) { check(false, `${name}: has no bounding box (not laid out)`); return false; }
  const res = await locator.evaluate((el, pt) => {
    const hit = document.elementFromPoint(pt.x, pt.y);
    return {
      self: !!hit && (el === hit || el.contains(hit) || hit.contains(el)),
      hit: hit ? `<${hit.tagName.toLowerCase()} class="${String(hit.className).slice(0, 60)}">` : 'null',
    };
  }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  check(res.self, `${name}: elementFromPoint at its centre resolves to the control${res.self ? '' : ` (got ${res.hit})`}`);
  return res.self;
}

async function openVoicePanel() {
  await p.goto(`${BASE}/settings`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await p.waitForTimeout(2500);
  await p.getByRole('button', { name: 'Voice settings' }).click();
  await p.locator('[aria-label="Voice settings"]').waitFor({ state: 'visible', timeout: 15000 });
  await p.waitForTimeout(1200);
  // One group renders at a time (2026-10-21): the action table is under Agents.
  await openGroup(p, 'Agents');
}

/** Open a Voice settings group from the rail, via the phone's Section list when the rail is folded. */
async function openGroup(page, name) {
  const dlg = page.locator('[aria-label="Voice settings"]');
  const item = dlg.getByRole('button', { name, exact: true });
  if (!(await item.first().isVisible())) {
    await dlg.getByRole('button', { name: /^Section: / }).first().click();
  }
  await item.first().click();
  await page.waitForTimeout(400);
}

/**
 * The band a control must land in to be genuinely reachable: inside the panel
 * and clear of its sticky footer.
 *
 * The footer is why this is not just "on screen". The first version of this
 * harness stopped as soon as a control was inside the WINDOW, which parked two
 * of them underneath the footer bar and reported a product defect that was not
 * one -- the controls scroll clear a moment later. Measuring the footer is the
 * difference between a gate and a rumour.
 */
async function panelBand() {
  return p.evaluate(() => {
    const panel = document.querySelector('[aria-label="Voice settings"]');
    if (!panel) return null;
    const pb = panel.getBoundingClientRect();
    // The footer is the last direct child that is a short full-width bar.
    const kids = [...panel.children];
    const last = kids[kids.length - 1];
    const fb = last ? last.getBoundingClientRect() : null;
    const footerTop = fb && fb.height > 0 && fb.height < 120 ? fb.top : pb.bottom;
    return { top: pb.top + 8, bottom: footerTop - 8 };
  });
}

/**
 * Bring a control into the reachable band with a REAL wheel, in either
 * direction. Programmatic scrollTop is not a scroll test -- it fires an event
 * but never chains and never involves the pointer.
 */
async function wheelTo(locator, name) {
  for (let i = 0; i < 60; i += 1) {
    const band = await panelBand();
    if (band && await locator.count() > 0 && await locator.first().isVisible()) {
      const box = await locator.first().boundingBox();
      if (box) {
        const mid = box.y + box.height / 2;
        if (mid > band.top && mid < band.bottom) return true;
        // Overshot upward: wheel back. This happens because the controls under
        // test sit near the END of a 2581px panel, so scrolling to the bottom
        // carries them off the TOP.
        await p.mouse.move(720, 400);
        await p.mouse.wheel(0, mid <= band.top ? -120 : 120);
        await p.waitForTimeout(110);
        continue;
      }
    }
    await p.mouse.move(720, 400);
    await p.mouse.wheel(0, 200);
    await p.waitForTimeout(110);
  }
  check(false, `${name}: could not be wheeled into the panel's reachable band`);
  return false;
}

try {
  const wsId = await seedWorkspace();
  check(!!wsId, `a real workspace exists to roster (${wsId})`);
  const put = await api('/api/voice', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      routing: {
        mode: 'multi',
        unaddressed: 'current',
        // A route row for a real workspace AND one for the main-chat sentinel.
        // The sentinel row is what makes the bulk add's main-chat row
        // observable: "switch to main chat" is only offered when something
        // already points at the sentinel, exactly as a workspace row is.
        agents: [
          { phrase: 'agent work', workspaceId: wsId },
          { phrase: 'agent chat', workspaceId: 'main-chat' },
        ],
      },
    }),
  });
  // The instrument validates ITSELF here: a refused PUT leaves routing in
  // single mode, the editor renders nothing, and every check below would fail
  // for a reason that has nothing to do with the controls.
  check(put?.routing?.mode === 'multi',
    `the roster was accepted and mode is multi${put?.error ? ` (server said: ${put.error})` : ''}`);
  const hasWorkspace = !!wsId && put?.routing?.mode === 'multi';

  console.log('\n1. the action table renders and its controls are reachable');
  await openVoicePanel();

  const rowAction = p.locator('select[aria-label="Action for agent work"]');
  if (await wheelTo(rowAction, 'the row action select')) {
    check(await rowAction.count() === 1, 'each table row carries its own action select');
    await hittable(rowAction.first(), 'row action select');
    // Absence of `action` on the stored row must READ BACK as route, or the
    // owner is told the field is unset when it is not.
    check(await rowAction.first().inputValue() === 'route',
      'a stored row with no action field shows Route, not blank');
  }

  console.log('\n2. the workspace picker is ABSENT for Dictate, not merely disabled');
  const draftAction = p.locator('select[aria-label="Action"]');
  if (await wheelTo(draftAction, 'the draft action select')) {
    await hittable(draftAction.first(), 'draft action select');
    check(await p.locator('select[aria-label="Workspace"]').count() === 1,
      'the workspace picker is present while the draft action is Route');
    await draftAction.first().selectOption('dictate');
    await p.waitForTimeout(400);
    check(await p.locator('select[aria-label="Workspace"]').count() === 0,
      'choosing Dictate REMOVES the workspace picker from the DOM');
    await draftAction.first().selectOption('route');
    await p.waitForTimeout(300);
    check(await p.locator('select[aria-label="Workspace"]').count() === 1,
      'choosing Route brings it back');
  }

  console.log('\n3. the unaddressed policy control reaches the server');
  const policy = p.locator('select[aria-label="Unaddressed turns"]');
  if (await wheelTo(policy, 'the unaddressed policy select')) {
    await hittable(policy.first(), 'unaddressed policy select');
    check(await policy.first().inputValue() === 'current',
      'it shows the value the config holds, not a hard-coded default');
    await policy.first().selectOption('cancel');
    await p.waitForTimeout(1800);
    const after = await api('/api/voice');
    check(after?.routing?.unaddressed === 'cancel',
      `changing it PERSISTS (server now reports ${after?.routing?.unaddressed})`);
    // Both SEEDED rows, not one: the policy patches ALONE, and sending it with
    // an undefined agents list would wipe the table the server merges over.
    check(Array.isArray(after?.routing?.agents) && after.routing.agents.length === 2,
      `and it did NOT wipe the table it was sent alongside (${after?.routing?.agents?.length} rows)`);
    await policy.first().selectOption('current');
    await p.waitForTimeout(1500);
  }

  console.log('\n4. the bulk switch-to control');
  const bulk = p.getByRole('button', { name: /add switch-to rows/i });
  if (await wheelTo(bulk, 'the bulk switch-to button')) {
    await hittable(bulk.first(), 'bulk switch-to button');
    if (!hasWorkspace) {
      console.log('SKIP  bulk-add behaviour: workspace fw-e2ework is not in this root\'s registry');
      check(await bulk.first().isDisabled(),
        'with no rostered workspace to add for, the button is disabled rather than writing junk');
    } else {
      await bulk.first().click({ timeout: 5000 });
      await p.waitForTimeout(1800);
      const one = await api('/api/voice');
      const views = (one?.routing?.agents ?? []).filter((a) => a.action === 'view');
      check(views.length === 2, `one click writes a view row per rostered destination (got ${views.length})`);
      // THE MAIN CHAT IS NOT A WORKSPACE -- no `fw-*` id, no directory, not in
      // the registry -- so it used to be skipped and the shared panel was a
      // ONE-WAY DOOR: leavable by voice with no way back. The row must exist AND
      // have been STORED, since PUT validates the whole table and the sentinel
      // is the one legal non-workspace id.
      check(views.some((a) => a.phrase === 'switch to main chat' && a.workspaceId === 'main-chat'),
        `the main chat got a switch-to row too (${views.map((a) => a.phrase).join(', ')})`);
      await bulk.first().click({ timeout: 5000 }).catch(() => {});
      await p.waitForTimeout(1500);
      const two = await api('/api/voice');
      const views2 = (two?.routing?.agents ?? []).filter((a) => a.action === 'view');
      check(views2.length === 2, 'a second click adds nothing -- the button is idempotent');
    }
  }

  console.log('\n5. the one-click dictate row');
  // THE REACHABLE HALF OF THE DICTATION DEFECT. There was no dictate row in the
  // live table, so every "dictate, buy milk" matched nothing and -- under the
  // 'current' policy -- was SENT to an agent. A phrase you must know to type is
  // a phrase nobody types, so the row is one click.
  const dictateBtn = p.getByRole('button', { name: /add a dictate row/i });
  if (await wheelTo(dictateBtn, 'the dictate-row button')) {
    await hittable(dictateBtn.first(), 'dictate-row button');
    await dictateBtn.first().click({ timeout: 5000 });
    await p.waitForTimeout(1800);
    const cfg = await api('/api/voice');
    const dict = (cfg?.routing?.agents ?? []).filter((a) => a.action === 'dictate');
    check(dict.length === 1, `one click writes exactly one dictate row (got ${dict.length})`);
    // The server REFUSES a dictate row carrying a workspaceId, so a row that
    // ROUND-TRIPPED is a row that omitted the key -- the assertion the unit test
    // cannot make, because it never crosses the wire.
    check(dict.length === 1 && !('workspaceId' in dict[0]),
      'and it round-tripped with NO workspaceId key, which the server would refuse');
    check(await dictateBtn.first().isDisabled(),
      'the button then disables itself -- a second row is a duplicate the save would 400 on');
  }

  console.log('\n6. the new cue stages are reachable');
  // The confirmations moved to Spoken replies (2026-10-21).
  await openGroup(p, 'Spoken replies');
  // Cue stages are folded by default; open each by its exact label first.
  const STAGE_LABELS = { sentFallback: 'Sent without an address', switched: 'Switched view', captured: 'Captured' };
  for (const stage of ['sentFallback', 'switched', 'captured']) {
    const toggle = p.getByRole('button', { name: STAGE_LABELS[stage], exact: true });
    if (await toggle.count() > 0 && await toggle.first().getAttribute('aria-expanded') === 'false') {
      await toggle.first().evaluate((el) => el.click());
    }
    const input = p.locator(`input[aria-label="Add a ${stage} cue line"]`);
    if (await wheelTo(input, `the ${stage} cue input`)) {
      await hittable(input.first(), `${stage} cue input`);
    }
  }

  await p.screenshot({ path: join(ART, 'voice-action-table.png'), fullPage: false });
  console.log(`  shot -> ${join(ART, 'voice-action-table.png')}`);

  check(pageErrors.length === 0, `no page errors${pageErrors.length ? `: ${pageErrors[0]}` : ''}`);

  // --- 6. PHONE WIDTHS -----------------------------------------------------
  // The desktop checks above all passed while the draft row's workspace picker
  // ran 78px past the right edge at 390 and 108px at 360 -- unreachable, and
  // with NO document scroll to reveal it because the panel clips. Nothing above
  // could see it: a 1440 viewport has room for four controls on one line and a
  // phone does not. The row wraps now; this is what keeps it wrapping.
  console.log('\n7. the action table fits a phone');
  for (const vp of [{ w: 390, h: 844, n: 'iphone13' }, { w: 360, h: 740, n: '360' }]) {
    const mctx = await browser.newContext({
      viewport: { width: vp.w, height: vp.h }, isMobile: true, hasTouch: true,
    });
    const mp = await mctx.newPage();
    await mp.goto(`${BASE}/settings`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await mp.waitForTimeout(3000);
    await mp.getByRole('button', { name: 'Voice settings' }).click();
    await mp.waitForTimeout(1500);
    await openGroup(mp, 'Agents');
    let reached = false;
    for (let i = 0; i < 60; i += 1) {
      const sel = mp.locator('select[aria-label="Action"]');
      if (await sel.count() > 0 && await sel.first().isVisible()) { reached = true; break; }
      await mp.mouse.move(vp.w / 2, vp.h / 2);
      await mp.mouse.wheel(0, 200);
      await mp.waitForTimeout(80);
    }
    check(reached, `[${vp.n}] the action table is reachable by scrolling`);
    if (reached) {
      const m = await mp.evaluate(() => {
        const rows = [];
        for (const n of ['Action', 'Workspace', 'Unaddressed turns']) {
          const el = document.querySelector(`select[aria-label="${n}"]`);
          if (el) {
            const r = el.getBoundingClientRect();
            rows.push({ n, past: Math.round(r.right - window.innerWidth) });
          }
        }
        const btn = [...document.querySelectorAll('button')]
          .find((x) => /add switch-to rows/i.test(x.textContent || ''));
        if (btn) rows.push({ n: 'bulk', past: Math.round(btn.getBoundingClientRect().right - window.innerWidth) });
        // A SECOND button on that line is exactly the kind of addition that fits
        // 1440 and runs off a phone -- the draft row's own history.
        const dbtn = [...document.querySelectorAll('button')]
          .find((x) => /add a dictate row/i.test(x.textContent || ''));
        if (dbtn) rows.push({ n: 'dictate-btn', past: Math.round(dbtn.getBoundingClientRect().right - window.innerWidth) });
        const d = document.documentElement;
        return { rows, hScroll: d.scrollWidth - d.clientWidth };
      });
      for (const r of m.rows) {
        check(r.past <= 0, `[${vp.n}] ${r.n} inside the viewport${r.past > 0 ? ` (+${r.past}px PAST)` : ''}`);
      }
      check(m.hScroll <= 0, `[${vp.n}] no sideways document scroll (+${m.hScroll}px)`);
      await mp.screenshot({ path: join(ART, `voice-action-table-${vp.n}.png`) });
    }
    await mctx.close();
  }
} finally {
  await browser.close();
}

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
