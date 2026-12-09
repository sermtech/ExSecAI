/**
 * E2E for the chat window agent switcher, against a server whose roster is
 * already configured (multi mode, two agents).
 *
 * Drives the REAL controls, by their real aria-labels, and asserts what a
 * jsdom unit test CANNOT: that the controls are genuinely hittable.
 * The original defect was the inline switcher rendering inside the header
 * action group's overflow-hidden at the docked width -- computed style said
 * visible, unit tests passed, and elementFromPoint at its centre returned the
 * clipping header div. Every interactive assertion here therefore checks
 * elementFromPoint BEFORE clicking, and clicks without force.
 *
 * Shape under test (post-fix):
 *  - COLLAPSED header (docked 399px, i.e. under NARROW_THRESHOLD): no inline
 *    switcher at all; the ring rides as rows at the top of the kebab
 *    ("More options") overflow menu.
 *  - WIDE header (fullscreen): the inline arrows + dots + label, clickable.
 *  - SINGLE mode: absent everywhere -- no arrows, no menu rows.
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = process.argv[process.argv.indexOf('--port') + 1] || '3197';
const BASE = `http://127.0.0.1:${PORT}`;
const ART = join(dirname(fileURLToPath(import.meta.url)), '_artifacts');
mkdirSync(ART, { recursive: true });

const issues = [];
const note = (a, d) => { issues.push(`[${a}] ${d}`); console.log(`ISSUE  [${a}] ${d}`); };
const ok = (n) => console.log(`pass   ${n}`);

const MULTI_ROSTER = {
  mode: 'multi',
  agents: [
    { phrase: 'agent work', workspaceId: 'fw-swwork' },
    { phrase: 'agent personal', workspaceId: 'fw-swpers' },
  ],
};
async function putRouting(routing) {
  await fetch(`${BASE}/api/voice`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ routing }),
  });
}

const browser = await chromium.launch({ args: ['--no-sandbox'] });
// deviceScaleFactor 3 so header crops are the same 3x scale as the originals.
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 3 });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });

await putRouting(MULTI_ROSTER);
await p.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 });
await p.waitForTimeout(4000);

// The switcher lives in the CHAT HEADER, which is hidden until the panel opens
// -- ChatPanel is never unmounted, so every query below filters for :visible.
async function openPanel() {
  await p.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-chat-panel')));
  await p.waitForTimeout(2000);
}

/** True when elementFromPoint at the locator's centre is the element or a descendant. */
async function centreHits(locator, name) {
  const box = await locator.boundingBox();
  if (!box) { note('ui', `${name}: no bounding box`); return false; }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const res = await locator.evaluate((el, pt) => {
    const hit = document.elementFromPoint(pt.x, pt.y);
    return {
      self: !!hit && (el === hit || el.contains(hit)),
      hit: hit ? `<${hit.tagName.toLowerCase()} class="${(hit.className || '').toString().slice(0, 80)}">` : 'null',
    };
  }, { x: cx, y: cy });
  if (!res.self) { note('ui', `${name}: elementFromPoint(${Math.round(cx)},${Math.round(cy)}) hits ${res.hit}, not the control`); return false; }
  ok(`${name}: elementFromPoint at centre resolves to the control`);
  return true;
}

async function cropHeader(file) {
  // The docked panel's header region, same window as the original evidence.
  await p.screenshot({ path: join(ART, file), clip: { x: 1041, y: 44, width: 399, height: 48 } });
  console.log(`  crop -> ${join(ART, file)}`);
}

const visibleKebab = () => p.locator('button[aria-label="More options"]:visible').first();
const menu = () => p.locator('[role="menu"]');
const menuRow = (label) => menu().locator(`[data-testid="chat-view-switcher-menu"] button[aria-label^="${label}"]`);
const terminalTab = () => p.locator('button:visible', { hasText: 'Terminal' }).first();

await openPanel();

// --- A. DOCKED (collapsed header): no inline switcher, kebab rows instead ---
if (await p.locator('[data-testid="chat-view-switcher"]:visible').count() > 0) {
  note('ui', 'inline switcher still rendered in the COLLAPSED header -- at 399px it has no room and gets clipped');
} else ok('collapsed header renders no inline switcher');

if (await visibleKebab().count() === 0) {
  note('ui', 'no visible "More options" kebab in the collapsed header');
} else {
  await visibleKebab().click();
  await p.waitForTimeout(600);
  let rowsOk = true;
  for (const label of ['Chat', 'agent work', 'agent personal']) {
    if (await menuRow(label).count() === 0) { note('ui', `overflow menu has no view row for "${label}"`); rowsOk = false; }
  }
  if (rowsOk) ok('overflow menu carries a row per view (Chat, agent work, agent personal)');

  if (rowsOk) {
    // Menu-open crop: proves the switcher is VISIBLE somewhere at docked width.
    const mb = await menu().boundingBox();
    if (mb) {
      await p.screenshot({ path: join(ART, 'switcher-docked-menu.png'), clip: { x: mb.x - 8, y: 44, width: Math.min(mb.width + 16, 420), height: Math.min(mb.height + (mb.y - 44) + 16, 500) } });
      console.log(`  crop -> ${join(ART, 'switcher-docked-menu.png')}`);
    }
    const hit = await centreHits(menuRow('agent work').first(), 'docked "agent work" row');
    if (hit) {
      try {
        await menuRow('agent work').first().click({ timeout: 5000 });
        await p.waitForTimeout(1500);
        if (await terminalTab().count() > 0) {
          note('ui', 'selecting "agent work" did not switch the surface (main Chat/Terminal tabs still visible)');
        } else ok('clicking the "agent work" row switches to the agent view');
      } catch (e) {
        note('ui', `click on "agent work" row failed: ${String(e).split('\n')[0]}`);
      }
    }

    // The agent view's own header must carry the same fold. Walk back home.
    if (await visibleKebab().count() === 0) {
      note('ui', 'agent view header has no visible kebab -- no way back at docked width');
    } else {
      await visibleKebab().click();
      await p.waitForTimeout(600);
      const cur = await menu().locator('[data-testid="chat-view-switcher-menu"] button[aria-current="true"]').getAttribute('aria-label').catch(() => null);
      if (!cur || !cur.startsWith('agent work')) note('ui', `agent view menu does not mark "agent work" current (marked: ${cur})`);
      else ok('agent view menu marks the current view');
      const backHit = await centreHits(menuRow('Chat').first(), 'agent-view "Chat" row');
      if (backHit) {
        await menuRow('Chat').first().click({ timeout: 5000 });
        await p.waitForTimeout(1500);
        if (await terminalTab().count() === 0) note('ui', 'selecting "Chat" from the agent view did not return to the main chat');
        else ok('the ring is walkable back to the main chat from the agent view');
      }
    }
  } else {
    await p.keyboard.press('Escape');
  }
}
await cropHeader('switcher-docked-header.png');

// --- B. FULLSCREEN (wide header): the inline switcher, genuinely hittable ---
await visibleKebab().click();
await p.waitForTimeout(500);
const fsRow = menu().locator('button', { hasText: 'Fullscreen' }).first();
if (await fsRow.count() === 0) { note('ui', 'no Fullscreen row in the overflow menu'); }
else {
  await fsRow.click();
  await p.waitForTimeout(1200);
  const inline = p.locator('[data-testid="chat-view-switcher"]:visible');
  if (await inline.count() === 0) {
    note('ui', 'fullscreen (wide) header renders no inline switcher');
  } else {
    ok('wide header renders the inline switcher');
    const next = p.locator('button[aria-label="Next chat view"]:visible').first();
    const label = () => p.locator('[data-testid="chat-view-label"]:visible').first().textContent();
    const hit = await centreHits(next, 'wide "Next chat view" arrow');
    if (hit) {
      try {
        await next.click({ timeout: 5000 });
        await p.waitForTimeout(1200);
        const l1 = await label();
        if (l1 !== 'agent work') note('ui', `next arrow did not advance the ring (label: ${l1})`);
        else ok('next arrow advances the ring (Chat -> agent work)');
        // Wrap the ring home, then one step back.
        await p.locator('button[aria-label="Next chat view"]:visible').first().click();
        await p.waitForTimeout(800);
        await p.locator('button[aria-label="Next chat view"]:visible').first().click();
        await p.waitForTimeout(800);
        if (await label() !== 'Chat') note('ui', `ring did not wrap back to Chat (label: ${await label()})`);
        else ok('ring wraps back to the main chat');
        await p.locator('button[aria-label="Previous chat view"]:visible').first().click();
        await p.waitForTimeout(800);
        if (await label() !== 'agent personal') note('ui', `previous arrow did not wrap to the last entry (label: ${await label()})`);
        else ok('previous arrow wraps to the last roster entry');
        await p.locator('button[aria-label="Next chat view"]:visible').first().click();
        await p.waitForTimeout(800);
      } catch (e) {
        note('ui', `wide-mode arrow click failed (pointer interception?): ${String(e).split('\n')[0]}`);
      }
    }
    const box = await inline.first().boundingBox();
    if (box) {
      await p.screenshot({ path: join(ART, 'switcher-fullscreen-header.png'), clip: { x: box.x - 60, y: 44, width: Math.min(box.width + 320, 900), height: 48 } });
      console.log(`  crop -> ${join(ART, 'switcher-fullscreen-header.png')}`);
    }
  }
  // Restore the panel so the single-mode pass sees the default layout.
  const restore = p.locator('button[aria-label="Restore panel"]:visible').first();
  if (await restore.count()) { await restore.click(); await p.waitForTimeout(800); }
}

if (errs.length) note('ui', `console/page errors: ${errs.slice(0, 4).join(' | ')}`);
else ok('no page errors while switching');

// --- C. SINGLE mode: absent everywhere -- no arrows, no menu rows ----------
await putRouting({ mode: 'single', agents: [{ phrase: 'agent work', workspaceId: 'fw-swwork' }] });
await p.reload({ waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4000);
await openPanel();
if (await p.locator('button[aria-label="Next chat view"]').count() > 0) {
  note('ui', 'switcher arrows still in the DOM in SINGLE mode -- must be absent, not disabled');
} else ok('arrows absent in single mode');
if (await visibleKebab().count()) {
  await visibleKebab().click();
  await p.waitForTimeout(600);
  if (await menu().locator('[data-testid="chat-view-switcher-menu"]').count() > 0) {
    note('ui', 'overflow menu still carries view rows in SINGLE mode');
  } else ok('overflow menu carries no view rows in single mode');
  await p.keyboard.press('Escape');
}

// Leave the server as found: multi roster restored.
await putRouting(MULTI_ROSTER);

console.log(`\n=== ${issues.length} issue(s) ===`);
for (const i of issues) console.log(`  ${i}`);
await browser.close();
process.exitCode = issues.length ? 1 : 0;
