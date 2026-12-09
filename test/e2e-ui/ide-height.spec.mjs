/**
 * /ide must fill the viewport and never grow the document, whatever is open.
 *
 * The defect this pins, reported 2026-08-08 and reproduced before the fix: with
 * the terminal BESIDE the editor, opening one 400-paragraph markdown file took
 * the document from 900px to 12,583px in a 900px viewport, so the status bar was
 * a long scroll away. The terminal was a follower, not a cause -- 400 lines of
 * output with no file open never grew anything, but xterm's fit addon then sized
 * itself to the blown-open box and measured 12,408px tall.
 *
 * The assertions are deliberately about what the USER experiences -- the document
 * does not scroll, and the status bar is on screen -- rather than about which
 * CSS declaration is present, so a different correct fix would still pass.
 *
 * The two-part fix lives in components/Layout.tsx: `h-screen` on the shell for
 * the full-bleed route (a definite height, where `min-h-screen` is only a floor)
 * and `min-h-0` on the content column. Neither half works alone; both are
 * exercised here, and the last test guards the thing the fix could plausibly
 * break -- ordinary routes must still scroll the document.
 */
import { test, expect } from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';

/** A workspace on disk with content tall enough to overflow any pane. */
function seedWorkspaceDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-e2e-ws-'));
  fs.writeFileSync(
    path.join(dir, 'BIG.md'),
    '# big\n\n' +
      Array.from({ length: 400 }, (_, i) => `Paragraph ${i + 1} of the long markdown fixture.`).join('\n\n') +
      '\n',
  );
  fs.writeFileSync(
    path.join(dir, 'big.ts'),
    Array.from({ length: 600 }, (_, i) => `export const line${i} = ${i}; // long code fixture`).join('\n') + '\n',
  );
  return dir;
}

let wsId = null;
let wsDir = null;

test.beforeAll(async ({ request }) => {
  wsDir = seedWorkspaceDir();
  const res = await request.post('/api/workspaces', {
    data: { name: 'Height E2E', directory: wsDir },
  });
  expect(res.ok(), 'workspace seeded over the real API').toBeTruthy();
  const body = await res.json();
  wsId = body.id || body.workspace?.id;
  expect(typeof wsId).toBe('string');
});

test.afterAll(() => {
  try { fs.rmSync(wsDir, { recursive: true, force: true }); } catch { /* locked */ }
});

/** How far the document exceeds the viewport. 0 means it does not scroll. */
const overflowPx = (page) =>
  page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);

/** Open /ide with the terminal on a chosen side, seeded before any script runs
 *  so no toggle animation lands inside a measurement. */
async function openIde(page, pos) {
  await page.addInitScript((p) => { localStorage.setItem('ide.panelPos', p); }, pos);
  await page.goto(`/ide/${wsId}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.ide-root', { timeout: 30_000 });
  // The tree and the open-files state finish mounting shortly after first paint;
  // clicking during that window lands on a row about to remount.
  await page.waitForTimeout(3000);
}

async function openLongMarkdown(page) {
  await page.getByText('BIG.md', { exact: true }).first().click();
  await expect(page.getByText('Paragraph 1 of the long markdown fixture.').first()).toBeVisible();
  await page.waitForTimeout(800);
}

test.describe('the terminal beside the editor', () => {
  test('a long markdown file does not grow the document', async ({ page }) => {
    await openIde(page, 'right');
    // The instrument has to be able to see a difference: prove the pane really
    // is side by side, or this asserts nothing about the reported condition.
    const sideBySide = await page.evaluate(() => {
      const ed = document.getElementById('ide-editor')?.getBoundingClientRect();
      const tm = document.getElementById('ide-terms')?.getBoundingClientRect();
      if (!ed || !tm) return null;
      return { sameRow: Math.abs(ed.top - tm.top) < 4, termRightOfEditor: tm.left >= ed.right - 6 };
    });
    expect(sideBySide, 'terminal panel is beside the editor').toMatchObject({
      sameRow: true, termRightOfEditor: true,
    });
    expect(await overflowPx(page), 'baseline').toBeLessThanOrEqual(1);

    await openLongMarkdown(page);

    // Before the fix this was +11,683.
    expect(await overflowPx(page), 'document must not scroll with a long file open')
      .toBeLessThanOrEqual(1);
  });

  // HONEST NOTE: this one passes with the fix REVERTED too, so it catches
  // nothing today -- Monaco virtualizes its viewport and never asked for its
  // content's height. It is kept as a regression guard for the code editor,
  // not counted as evidence about the reported defect. The markdown case is
  // the one that reproduces it (12,583px before the fix, 900px after).
  test('a 600-line file in Monaco does not grow the document', async ({ page }) => {
    await openIde(page, 'right');
    await page.getByText('big.ts', { exact: true }).first().click();
    // Monaco's core is fetched on first use; allow a cold load.
    await page.waitForSelector('.monaco-editor', { timeout: 90_000 });
    await page.waitForTimeout(1500);

    expect(await overflowPx(page)).toBeLessThanOrEqual(1);
  });

  test('the status bar stays on screen without scrolling', async ({ page }) => {
    // The user-facing symptom, asserted as the user meets it: the bar that names
    // the file and the terminal count was a full scroll below the fold.
    await openIde(page, 'right');
    await openLongMarkdown(page);

    const bar = page.getByText(path.basename(wsDir)).first();
    await expect(bar).toBeVisible();
    const onScreen = await bar.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { bottom: Math.round(r.bottom), viewport: window.innerHeight };
    });
    expect(onScreen.bottom, 'status bar is inside the viewport')
      .toBeLessThanOrEqual(onScreen.viewport + 1);
  });

  test('terminal output does not grow it either', async ({ page }) => {
    await openIde(page, 'right');
    await openLongMarkdown(page);

    // Click the SCREEN, not `.xterm-helper-textarea`: that helper input is
    // deliberately invisible, so a click on it is refused and a forced one is a
    // silent no-op -- which is how the first version of this test typed 300
    // lines into nothing and still reported the terminal as exercised.
    //
    // Scoped to the IDE panel AND to `:visible`: inactive terminal tabs stay
    // mounted so their PTYs survive, and this page holds several, so `.first()`
    // alone picks a hidden one.
    const screen = page.locator('#ide-terms .terminal.xterm:visible').first();
    await expect(screen).toBeVisible();
    await screen.click();

    /**
     * How full the terminal's scrollback is, as slider / track.
     *
     * NOT `.xterm-viewport.scrollHeight`: xterm v5 draws its own scrollbar, so
     * that element never scrolls natively and its scrollHeight equals its
     * clientHeight whatever the buffer holds -- an assertion on it fails while
     * 300 lines are visibly on screen.
     */
    const sliderRatio = () => page.evaluate(() => {
      const bar = [...document.querySelectorAll('#ide-terms .scrollbar.vertical')]
        .find(el => el.getBoundingClientRect().height > 0);
      const slider = bar?.querySelector('.slider');
      if (!bar || !slider) return null;
      return slider.getBoundingClientRect().height / bar.getBoundingClientRect().height;
    });
    const before = await sliderRatio();
    expect(before, 'the terminal has a scrollbar').not.toBeNull();

    // PowerShell syntax: that is what the PTY starts on this platform. A CMD
    // loop typed here errors out and produces nothing, which the scrollback
    // assertion below then catches instead of quietly passing.
    await page.keyboard.type('1..300 | ForEach-Object { "probe line $_" }');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(6000);

    // Validate the instrument before believing the result: 300 lines must have
    // gone into the terminal's OWN scrollback. That is the property under test
    // -- the output belongs in the terminal, not in the page's height.
    const after = await sliderRatio();
    expect(after, 'the output really landed in the terminal scrollback')
      .toBeLessThan(before * 0.9);

    expect(await overflowPx(page)).toBeLessThanOrEqual(1);
    // xterm sizes itself to whatever box it is given, so its height is the tell
    // that the box is sane. Before the fix this element measured 12,408px.
    // The VISIBLE one: hidden tabs measure 0 and would pass a "fits" assertion
    // for the wrong reason.
    const xtermHeight = await page.evaluate(() => {
      const el = [...document.querySelectorAll('#ide-terms .terminal.xterm')]
        .find(e => e.getBoundingClientRect().height > 0);
      return el ? Math.round(el.getBoundingClientRect().height) : -1;
    });
    expect(xtermHeight, 'found the live terminal').toBeGreaterThan(0);
    expect(xtermHeight, 'the terminal fits the viewport').toBeLessThanOrEqual(900);
  });
});

test('the terminal below the editor is unchanged', async ({ page }) => {
  // This layout never had the defect; it is here so the fix cannot regress it.
  await openIde(page, 'bottom');
  await openLongMarkdown(page);
  expect(await overflowPx(page)).toBeLessThanOrEqual(1);
});

test('the phone layout still fits, with the bottom nav reachable', async ({ page }) => {
  // The fix pins the shell to the viewport height on this route for EVERY
  // width, and the compact branch of /ide is a different tree (three tabbed
  // surfaces) sharing that shell, with a fixed bottom nav over it. If the pin
  // squeezed it, the nav or the surface would be off screen.
  await page.setViewportSize({ width: 390, height: 844 });
  await openIde(page, 'right');

  expect(await overflowPx(page), 'no vertical document scroll at 390px').toBeLessThanOrEqual(1);
  const sideways = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(sideways, 'no sideways scroll at 390px').toBeLessThanOrEqual(1);

  // The bottom nav is fixed, so being on screen is what makes it reachable.
  const nav = page.locator('nav').last();
  await expect(nav).toBeVisible();
  const navBox = await nav.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), viewport: window.innerHeight };
  });
  expect(navBox.bottom).toBeLessThanOrEqual(navBox.viewport + 1);
  expect(navBox.top).toBeLessThan(navBox.viewport);

  // And the editor surface still has real room rather than being crushed.
  const surface = await page.evaluate(() => {
    const el = document.querySelector('.ide-root');
    return el ? Math.round(el.getBoundingClientRect().height) : -1;
  });
  expect(surface).toBeGreaterThan(400);
});

test('ordinary routes still scroll the document', async ({ page }) => {
  // The fix pins the shell to the viewport height, which would be a much worse
  // bug if it reached every page: a long task list that cannot be scrolled.
  // /ide is the only full-bleed route, so every other one keeps its floor.
  await page.goto('/prompts', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  const shell = await page.evaluate(() => {
    const el = document.querySelector('#root > div');
    const cs = getComputedStyle(el);
    return { height: cs.height, minHeight: cs.minHeight, viewport: window.innerHeight };
  });
  // Not pinned: the shell may exceed the viewport on a scrolling route.
  expect(parseFloat(shell.minHeight)).toBeGreaterThanOrEqual(shell.viewport - 1);
  const canGrow = await page.evaluate(() => {
    // Force content taller than the viewport and confirm the document follows.
    const probe = document.createElement('div');
    probe.style.height = '3000px';
    document.querySelector('main > div')?.appendChild(probe);
    const grew = document.documentElement.scrollHeight > window.innerHeight + 100;
    probe.remove();
    return grew;
  });
  expect(canGrow, 'a scrolling route must still be able to grow the document').toBe(true);
});
