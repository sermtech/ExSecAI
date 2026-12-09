/**
 * The browser half of the ModelPicker placement fix.
 *
 * `placeDropdown` is unit-tested in the client suite, but jsdom has no layout,
 * so nothing there can see whether the list a real phone draws is ON SCREEN.
 * This drives real Chrome at an iPhone 13 viewport and asserts the one property
 * that matters: every model row the open list draws is inside the viewport.
 *
 * Two call sites, because they fail differently. Settings only broke when the
 * user had scrolled the trigger into the lower half of the page; the chat's
 * mobile picker broke ALWAYS, because it lives in a bottom sheet and its
 * trigger is by construction ~30px off the bottom edge.
 *
 * Measured before the fix, chat path: list at y=636 h=323 in a 664px viewport,
 * 0 of 20 rows reachable -- and `position: fixed` means scrolling cannot save it.
 *
 * Usage: node test/manual/model-picker-mobile.mjs [baseUrl]
 * Requires a dashboard already running (default http://127.0.0.1:3001) serving a
 * CURRENT client build -- run `npx tsc -b && npx vite build` in
 * scripts/dashboard/client first, or this measures the old bundle.
 */
import { chromium, devices } from 'playwright';

const BASE = process.argv[2] || 'http://127.0.0.1:3001';
const failures = [];

function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
  if (!ok) failures.push(name);
}

/**
 * The open list must be inside the viewport, and every model must be REACHABLE.
 *
 * Reachable, not visible: rows past the fold of the list's own scroll container
 * are correctly clipped, and that was never the bug. The bug was a `fixed` panel
 * parked past the bottom edge, where the document scroll cannot reach it and the
 * list has nothing to scroll. So this asserts the panel's box, then scrolls the
 * list to its end and checks the LAST row landed on screen.
 */
async function assertListOnScreen(page, label) {
  const vp = page.viewportSize();
  const panel = page.locator('[data-popover-portal]').nth(1);
  const box = await panel.boundingBox();
  if (!box) {
    check(`${label}: list is drawn`, false, 'no bounding box');
    return;
  }
  check(
    `${label}: list within viewport`,
    box.y >= 0 && box.y + box.height <= vp.height && box.x >= 0 && box.x + box.width <= vp.width,
    `box=${JSON.stringify(box)} vp=${vp.width}x${vp.height}`,
  );

  const rows = await page.locator('[data-popover-portal] button').all();
  const visible = [];
  for (const r of rows) {
    const b = await r.boundingBox();
    if (b && b.y >= 0 && b.y + b.height <= vp.height) visible.push(b);
  }
  check(`${label}: model rows visible without scrolling`, visible.length >= 5, `${visible.length}/${rows.length}`);

  const list = panel.locator('div.overflow-y-auto').first();
  await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(200);
  const lastBox = await rows[rows.length - 1].boundingBox();
  check(
    `${label}: last of ${rows.length} rows reachable by scrolling`,
    !!lastBox && lastBox.y >= 0 && lastBox.y + lastBox.height <= vp.height,
    `last=${JSON.stringify(lastBox)}`,
  );
}

const browser = await chromium.launch();
const context = await browser.newContext({ ...devices['iPhone 13'] });
const page = await context.newPage();

try {
  // --- Settings: trigger scrolled to the lower half of the screen ---
  await page.goto(`${BASE}/settings`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  const settingsTrigger = page.locator('button:has(svg.lucide-chevron-down)').first();
  await settingsTrigger.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  // Put it near the bottom edge, which is where the old placement died.
  await page.mouse.wheel(0, -260);
  await page.waitForTimeout(400);
  const stBox = await settingsTrigger.boundingBox();
  check('settings: trigger is in the lower half', stBox.y > page.viewportSize().height / 2, `y=${stBox.y}`);
  await settingsTrigger.click();
  await page.waitForTimeout(500);
  await assertListOnScreen(page, 'settings');

  // --- Chat: the mobile bottom sheet ---
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3500);
  await page.locator('button[title="Open Panel"]').first().click();
  await page.waitForTimeout(1200);
  await page.locator('button[aria-label="More options"]').first().click();
  await page.waitForTimeout(500);
  await page.locator('button:has-text("Model:")').first().click();
  await page.waitForTimeout(900);
  const sheetTrigger = page.locator('[role="dialog"] button:has(svg.lucide-chevron-down)').first();
  await sheetTrigger.click();
  await page.waitForTimeout(700);
  await assertListOnScreen(page, 'chat sheet');
} finally {
  await browser.close();
}

console.log(failures.length ? `\n${failures.length} FAILED` : '\nall checks passed');
process.exit(failures.length ? 1 : 0);
