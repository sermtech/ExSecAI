/**
 * The gesture half of the apple-design verification.
 *
 * `apple-design-verify.mjs` measures computed styles, which cannot exercise a
 * gesture: it proved the tokens, contrast and transitions, and said nothing
 * about whether the spring is interruptible, whether the sheet reads momentum,
 * or whether a drag handle can actually be dragged. This drives real pointer
 * events at the real built client and measures the outcome.
 *
 * EVERY CLAIM HERE CARRIES ITS OWN CONTROL CONDITION, because a gesture test
 * that only tries the happy path cannot tell "the feature works" from "the
 * assertion is trivially true". The strongest example is G5/G6: the SAME drag
 * distance is performed slowly and then as a flick, and the two must produce
 * OPPOSITE outcomes. Only momentum projection can do that -- a position
 * threshold would give the same answer to both, and that is exactly what the
 * pair is designed to detect.
 *
 *   G1  focus stays inside an open modal (control: it escapes when none is open)
 *   G2  the shared menu opens anchored, arrow-navigates, and Escape restores focus
 *   G3  the chat panel resizes by POINTER events (control: the other direction)
 *   G4  the open is a spring, caught mid-flight (control: reduced motion is instant)
 *   G5  a slow short drag on the sheet springs back
 *   G6  the SAME distance flicked dismisses -- momentum projection
 *   G7  a finger can grab the panel edge on an iPad (control: a mouse cannot from there)
 *
 * Usage: node test/manual/apple-gesture-verify.mjs [--port 3995] [--headed]
 * Run against a THROWAWAY data root (test/manual/stream-hub-server.mjs).
 */
import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';

const portArg = process.argv.indexOf('--port');
const PORT = portArg > -1 ? Number(process.argv[portArg + 1]) : 3995;
const HEADED = process.argv.includes('--headed');
const BASE = `http://127.0.0.1:${PORT}`;

/** The one selector for the mobile bottom sheet, so a rename cannot make a
  * check silently look for nothing and pass. */
const SHEET_SEL = '[role="dialog"][aria-label*="odel"]';

/** Opens the chat panel with the app's own event (lib/chat-open.ts). The old
  * "Open Panel" floating button went with the calm redesign (2026-10-27). */
const openChat = (page) => page.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-chat-panel')));

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ' -- ' + detail : ''}`);
}

const PW_ROOT = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
const exe = (fs.existsSync(PW_ROOT) ? fs.readdirSync(PW_ROOT) : [])
  .filter((d) => /^chromium-\d+$/.test(d))
  .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
  .map((d) => path.join(PW_ROOT, d, 'chrome-win64', 'chrome.exe'))
  .find((p) => fs.existsSync(p));
if (!exe) { console.error('No chromium under ' + PW_ROOT); process.exit(2); }

const browser = await chromium.launch({ executablePath: exe, headless: !HEADED });

/**
 * A SLOW drag, driven over CDP, sampling the sheet's transform as it goes.
 * The samples are the point: without them "the sheet stayed" cannot be told
 * apart from "the drag never registered", and the spring-back check would pass
 * on a completely broken handler.
 */
async function slowDragY(page, sel, x, y, dy, steps = 10) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  const moved = [];
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(x, y + (dy * i) / steps);
    moved.push(await page.evaluate((s) => {
      const d = document.querySelector(s);
      return d ? Math.round(new DOMMatrixReadOnly(getComputedStyle(d).transform).m42) : null;
    }, sel));
    await page.waitForTimeout(55);
  }
  await page.mouse.up();
  return moved;
}

/**
 * A FLICK. This cannot be driven over CDP: every mouse.move is a round trip,
 * so the gap between the last move and the release is tens of milliseconds of
 * transport latency, and the release velocity measured in the page collapses to
 * near zero. Measured, not assumed -- a CDP "40ms" flick of 17px came out slow
 * enough to spring back, which read as a product failure and was not one.
 *
 * So: a REAL pointerdown first (setPointerCapture rejects a pointerId that was
 * never activated), then the moves and the release dispatched INSIDE the page
 * with a busy-wait between them, so their timeStamps are genuinely milliseconds
 * apart and the velocity the hook computes is the velocity intended.
 */
async function flickY(page, sel, x, y, dy, stepMs = 7, steps = 5) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  const span = await page.evaluate(({ s, x, y, dy, stepMs, steps }) => {
    const d = document.querySelector(s);
    const el = d.querySelector('.touch-none') || d;
    const wait = (ms) => { const t = performance.now(); while (performance.now() - t < ms) { /* spin */ } };
    const fire = (type, cy) => el.dispatchEvent(new PointerEvent(type, {
      pointerId: 1, isPrimary: true, bubbles: true, cancelable: true,
      clientX: x, clientY: cy, pointerType: 'mouse', button: 0,
      buttons: type === 'pointerup' ? 0 : 1,
    }));
    const t0 = performance.now();
    for (let i = 1; i <= steps; i++) { wait(stepMs); fire('pointermove', y + (dy * i) / steps); }
    const t1 = performance.now();
    fire('pointerup', y + dy);
    return t1 - t0;
  }, { s: sel, x, y, dy, stepMs, steps });
  await page.mouse.up().catch(() => { /* the page already saw the release */ });
  return span;
}

// ===========================================================================
// G1 -- focus trap, with the control FIRST so the assertion cannot be trivial.
// ===========================================================================
{
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(BASE + '/prompts', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1600);

  // CONTROL: with no modal open, tabbing must WANDER across the page. If it did
  // not, "focus stayed inside the dialog" below would be true of any page.
  const seenNoModal = new Set();
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Tab');
    seenNoModal.add(await page.evaluate(() => {
      const a = document.activeElement;
      return a ? (a.getAttribute('aria-label') || a.textContent || a.tagName).trim().slice(0, 20) : 'none';
    }));
  }
  check('G1-control focus wanders when no modal is open', seenNoModal.size >= 5,
    `${seenNoModal.size} distinct targets in 20 tabs`);

  await page.getByRole('button', { name: /^New$/ }).first().click();
  await page.waitForTimeout(700);

  const opened = await page.evaluate(() => !!document.querySelector('[role="dialog"],[role="alertdialog"]'));
  check('G1 prompt editor opens as a dialog', opened);

  if (opened) {
    let escaped = null;
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press('Tab');
      const inside = await page.evaluate(() => {
        const d = document.querySelector('[role="dialog"],[role="alertdialog"]');
        return d ? d.contains(document.activeElement) : false;
      });
      if (!inside) { escaped = i + 1; break; }
    }
    check('G1 focus never leaves the open dialog', escaped === null,
      escaped === null ? '30 tabs, all inside' : `escaped on tab ${escaped}`);
  }
  await page.close();
}

// ===========================================================================
// G2 -- the shared DropdownMenu: anchored origin, arrows, Escape restores focus.
// ===========================================================================
{
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(BASE + '/prompts', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1600);

  const trigger = page.getByTitle('Sort prompts');
  await trigger.click();
  await page.waitForTimeout(450);

  const menu = await page.evaluate(() => {
    const m = document.querySelector('[role="menu"]');
    if (!m) return null;
    const cs = getComputedStyle(m);
    return {
      origin: cs.transformOrigin,
      items: m.querySelectorAll('[role="menuitem"]').length,
      focusInside: m.contains(document.activeElement),
    };
  });
  check('G2 menu opens with role=menu and menuitems', !!menu && menu.items > 0,
    menu ? `${menu.items} items, focus inside=${menu.focusInside}` : 'no [role=menu]');

  if (menu) {
    // Anchored, not centred: a popover that scales from its own middle has no
    // spatial relationship to the control that opened it.
    const centred = /^(50%|.*\b50%\s+50%)/.test(menu.origin.trim()) || menu.origin.trim() === '50% 50%';
    check('G2 menu transform-origin is anchored, not centred', !centred, `origin=${menu.origin}`);

    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(150);
    const onItem = await page.evaluate(() =>
      document.activeElement?.getAttribute('role') === 'menuitem');
    check('G2 ArrowDown moves focus onto a menuitem', onItem);

    await page.keyboard.press('Escape');
    await page.waitForTimeout(350);
    const after = await page.evaluate(() => ({
      open: !!document.querySelector('[role="menu"]'),
      onTrigger: document.activeElement?.getAttribute('title') === 'Sort prompts',
    }));
    check('G2 Escape closes the menu', !after.open);
    check('G2 Escape returns focus to the trigger', after.onTrigger,
      `activeElement title=${after.onTrigger}`);
  }
  await page.close();
}

// ===========================================================================
// G3 -- the chat panel resizes by POINTER events. Control: opposite direction.
// ===========================================================================
{
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1600);
  await openChat(page);
  await page.waitForTimeout(1000);

  const handle = await page.evaluate(() => {
    const h = document.querySelector('.panel-resize-handle');
    if (!h) return null;
    const r = h.getBoundingClientRect();
    const p = h.closest('[class*="fixed"]');
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, panelW: p ? p.getBoundingClientRect().width : 0 };
  });
  check('G3 resize handle is present and hit-testable', !!handle && handle.panelW > 0,
    handle ? `panel ${Math.round(handle.panelW)}px` : 'no handle');

  if (handle) {
    // Handle is on the panel's LEFT edge: dragging LEFT must WIDEN it.
    await page.mouse.move(handle.x, handle.y);
    await page.mouse.down();
    await page.mouse.move(handle.x - 120, handle.y, { steps: 14 });
    await page.mouse.up();
    await page.waitForTimeout(500);

    const wider = await page.evaluate(() => {
      const h = document.querySelector('.panel-resize-handle');
      const p = h?.closest('[class*="fixed"]');
      return {
        w: p ? p.getBoundingClientRect().width : 0,
        stored: Number(localStorage.getItem('secretary-panel-width') || 0),
      };
    });
    const grew = wider.w - handle.panelW;
    check('G3 dragging the handle LEFT widens the panel', grew > 90 && grew < 150,
      `${Math.round(handle.panelW)} -> ${Math.round(wider.w)} (+${Math.round(grew)}px)`);
    check('G3 the new width persists to localStorage',
      Math.abs(wider.stored - wider.w) < 6, `stored=${wider.stored} actual=${Math.round(wider.w)}`);

    // CONTROL: the opposite drag must NARROW it. Without this, a handler that
    // merely resized on any drag would pass the check above.
    const h2 = await page.evaluate(() => {
      const h = document.querySelector('.panel-resize-handle');
      const r = h.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await page.mouse.move(h2.x, h2.y);
    await page.mouse.down();
    await page.mouse.move(h2.x + 70, h2.y, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(500);
    const narrower = await page.evaluate(() => {
      const p = document.querySelector('.panel-resize-handle')?.closest('[class*="fixed"]');
      return p ? p.getBoundingClientRect().width : 0;
    });
    check('G3-control dragging RIGHT narrows it again',
      narrower < wider.w - 40, `${Math.round(wider.w)} -> ${Math.round(narrower)}`);
  }
  await page.close();
}

// ===========================================================================
// G4 -- the open is a SPRING: caught mid-flight. Control: reduced motion.
// ===========================================================================
async function sampleOpen(page, label, expectAnimated) {
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1600);
  await page.evaluate(() => localStorage.setItem('secretary-chat-panel-open', 'false'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);

  await openChat(page);
  const samples = [];
  for (let i = 0; i < 10; i++) {
    samples.push(await page.evaluate(() => {
      const p = document.querySelector('.panel-resize-handle')?.closest('[class*="fixed"]')
        || document.querySelector('[class*="fixed"][class*="top-12"]');
      if (!p) return null;
      const m = new DOMMatrixReadOnly(getComputedStyle(p).transform);
      return Math.round(m.m41);
    }));
    await page.waitForTimeout(45);
  }
  const vals = samples.filter((v) => v !== null);
  const mid = vals.filter((v) => v > 4);
  await page.waitForTimeout(1200);
  const settled = await page.evaluate(() => {
    const p = document.querySelector('.panel-resize-handle')?.closest('[class*="fixed"]');
    if (!p) return null;
    return Math.round(new DOMMatrixReadOnly(getComputedStyle(p).transform).m41);
  });

  check(`G4${expectAnimated ? '' : '-control'} ${label}`,
    expectAnimated ? mid.length >= 2 : mid.length <= 1,
    `translateX samples [${vals.join(', ')}] -> settled ${settled}`);
  check(`G4${expectAnimated ? '' : '-control'} ${label}: settles at 0`, settled === 0, `settled=${settled}`);
}
{
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await sampleOpen(page, 'panel open is caught mid-flight (spring)', true);
  await page.close();

  const rm = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  await sampleOpen(rm, 'reduced motion arrives without travelling', false);
  await rm.close();
}

// ===========================================================================
// G5 / G6 -- THE MOMENTUM PROOF. Same distance, slow vs flicked.
// ===========================================================================
async function openSheet(page) {
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1800);
  await openChat(page); await page.waitForTimeout(1000);
  // The chat header's "More options" overflow carries the "Model: ..." item,
  // which is what opens the bottom sheet on a compact viewport.
  const more = page.getByTitle('More options').first();
  if (await more.count()) { await more.click(); await page.waitForTimeout(500); }
  const modelItem = page.getByText(/^Model:/).first();
  if (await modelItem.count()) { await modelItem.click(); await page.waitForTimeout(800); }
  return page.evaluate((SEL) => {
    const d = document.querySelector(SEL);
    if (!d) return null;
    const r = d.getBoundingClientRect();
    const grab = d.querySelector('.touch-none');
    const gr = grab ? grab.getBoundingClientRect() : r;
    return { h: r.height, gx: gr.x + gr.width / 2, gy: gr.y + gr.height / 2 };
  }, SHEET_SEL);
}
{
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const sheet = await openSheet(page);
  check('G5 bottom sheet opens on a compact viewport', !!sheet,
    sheet ? `height ${Math.round(sheet.h)}px` : 'sheet not reachable');

  if (sheet) {
    // Deliberately BELOW the 35%-of-height dismissal distance, so position
    // alone can never explain a dismissal.
    const dy = Math.round(sheet.h * 0.15);
    const threshold = (sheet.h * 0.35).toFixed(1);

    const tracked = await slowDragY(page, SHEET_SEL, sheet.gx, sheet.gy, dy, 10);
    // The sheet must actually have FOLLOWED the pointer. Without this the
    // spring-back check below would pass just as well on a dead handler.
    const followed = tracked.filter((v) => v !== null && v > 0);
    check('G5 the sheet tracks the pointer 1:1 during the drag',
      followed.length >= 4 && Math.max(...followed) >= dy - 3,
      `offsets [${tracked.join(', ')}] for a ${dy}px drag`);

    await page.waitForTimeout(900);
    const afterSlow = await page.evaluate((s) => !!document.querySelector(s), SHEET_SEL);
    check(`G5 a SLOW ${dy}px drag springs back (sheet stays)`, afterSlow,
      `${dy}px over ~550ms, well under the ${threshold}px position threshold`);

    const sheet2 = afterSlow ? sheet : await openSheet(page);
    if (sheet2) {
      const span = await flickY(page, SHEET_SEL, sheet2.gx, sheet2.gy, dy);
      await page.waitForTimeout(1200);
      const afterFlick = await page.evaluate((s) => !!document.querySelector(s), SHEET_SEL);
      check(`G6 the SAME ${dy}px FLICKED dismisses it (momentum projection)`, !afterFlick,
        `${dy}px in ${span.toFixed(0)}ms = ${Math.round((dy / span) * 1000)}px/s; ` +
        `still under the ${threshold}px position threshold, so ONLY projected ` +
        `momentum can explain this differing from G5`);
    }
  }
  await page.close();
}

// ===========================================================================
// G7 -- the panel edge is reachable by a FINGER (iPad landscape, 2026-10-28).
// The edge was a 5px strip at every size and its only cue a :hover line, so on
// an iPad the handle existed but no fingertip could land on it. Driven with a
// REAL touch (CDP Input.dispatchTouchEvent), not a mouse in a touch context.
// Control: on a mouse, the same spot outside the edge is NOT the handle.
// ===========================================================================
{
  const openPanel = async (page) => {
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1600);
    await openChat(page);
    await page.waitForTimeout(1000);
  };
  const probe = (page) => page.evaluate(() => {
    const h = document.querySelector('.panel-resize-handle');
    const p = h?.closest('[class*="fixed"]');
    if (!h || !p) return null;
    const r = p.getBoundingClientRect();
    const y = r.y + r.height / 2;
    const at = (x) => { const el = document.elementFromPoint(x, y); return !!el && h.contains(el); };
    const grip = getComputedStyle(h, '::before');
    return {
      coarse: matchMedia('(pointer: coarse)').matches,
      edge: r.x, y, panelW: r.width,
      outside: at(r.x - 24), farOutside: at(r.x - 60),
      gripH: grip.content === 'none' ? 0 : parseFloat(grip.height) || 0,
    };
  });

  const desk = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await openPanel(desk);
  const d = await probe(desk);
  check('G7-control on a mouse, 24px outside the edge is not the handle and no grip is drawn',
    !!d && !d.coarse && !d.outside && d.gripH === 0, JSON.stringify(d));
  await desk.close();

  const ctx = await browser.newContext({ viewport: { width: 1194, height: 834 }, hasTouch: true });
  const page = await ctx.newPage();
  await openPanel(page);
  const t = await probe(page);
  // Without a coarse pointer every check below would measure the desktop rule.
  check('G7 the iPad-landscape context reports a coarse pointer', !!t && t.coarse, JSON.stringify(t));
  check('G7 a finger 24px outside the edge lands on the handle (60px does not)',
    !!t && t.outside && !t.farOutside, JSON.stringify(t));
  check('G7 a grip is drawn on touch (there is no hover to reveal the edge)',
    !!t && t.gripH >= 32, t ? `grip ${t.gripH}px tall` : 'no handle');

  if (t) {
    const cdp = await ctx.newCDPSession(page);
    const touch = (type, x) => cdp.send('Input.dispatchTouchEvent',
      { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: t.y }] });
    const x0 = t.edge - 24;
    await touch('touchStart', x0);
    for (let i = 1; i <= 12; i++) { await touch('touchMove', x0 - 10 * i); await page.waitForTimeout(16); }
    await touch('touchEnd', x0 - 120);
    await page.waitForTimeout(500);
    const w = await page.evaluate(() =>
      document.querySelector('.panel-resize-handle')?.closest('[class*="fixed"]')?.getBoundingClientRect().width ?? 0);
    const grew = w - t.panelW;
    check('G7 a touch drag LEFT from outside the edge widens the panel', grew > 90 && grew < 150,
      `${Math.round(t.panelW)} -> ${Math.round(w)} (+${Math.round(grew)}px)`);
  }
  await ctx.close();
}

await browser.close();
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
