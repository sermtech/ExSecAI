/**
 * Read-only crowding diagnostic for the app header, the dashboard and the chat
 * surface, at desktop and phone widths, with and without an error banner.
 *
 * It reports MEASUREMENTS, not a verdict: horizontal overflow, the free space
 * left in each control row, adjacent controls closer than a comfortable gap,
 * clipped text, and undersized touch targets. The owner's report was that
 * things are "crammed, especially when error messages are present" and that the
 * chat header's icons crowd at half screen -- so the harness reproduces exactly
 * those two states rather than sampling a default one and guessing.
 *
 * THE ERROR STATE IS REAL, NOT SIMULATED IN PROSE: the app header's wake-word
 * error is a `role="alert"` span capped at 220px that only appears when voice
 * fails, which no fresh page will show. It is injected with the SAME classes
 * the component uses, then the row is re-measured, so the consequence is
 * observed rather than argued.
 *
 * Usage: node test/manual/ui-crowding-diag.mjs [--port 3001] [--shots]
 * Navigation and measurement only -- nothing is saved, sent or deleted.
 */
import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const portArg = process.argv.indexOf('--port');
const PORT = portArg > -1 ? Number(process.argv[portArg + 1]) : 3001;
const SHOTS = process.argv.includes('--shots');
const BASE = `http://127.0.0.1:${PORT}`;
const SHOT_DIR = path.join(HERE, '_ui-crowding');

/** Below this, two adjacent controls read as touching. */
const TIGHT_GAP = 6;
/** WCAG 2.5.5 / Apple HIG floor for a finger target. */
const TOUCH_MIN = 44;

const PW_ROOT = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
const exe = (fs.existsSync(PW_ROOT) ? fs.readdirSync(PW_ROOT) : [])
  .filter((d) => /^chromium-\d+$/.test(d))
  .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
  .map((d) => path.join(PW_ROOT, d, 'chrome-win64', 'chrome.exe'))
  .find((p) => fs.existsSync(p));
if (!exe) { console.error('No chromium under ' + PW_ROOT); process.exit(2); }

const findings = [];
function note(sev, where, what) { findings.push({ sev, where, what }); }

const MEASURE = ({ tightGap, touchMin, isPhone }) => {
  const out = { rows: [], overflow: [], clipped: [], small: [], docOverflow: null };
  const label = (el) => {
    const t = (el.getAttribute('title') || el.getAttribute('aria-label') || el.textContent || '').trim();
    return (t || el.tagName.toLowerCase()).slice(0, 26);
  };

  if (document.documentElement.scrollWidth > document.documentElement.clientWidth + 1) {
    out.docOverflow = {
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    };
  }

  // Control rows worth judging: a flex row with three or more visible children.
  const rows = Array.from(document.querySelectorAll('header, .flex'));
  for (const row of rows) {
    const cs = getComputedStyle(row);
    if (cs.display !== 'flex' || cs.flexDirection.startsWith('column')) continue;
    const r = row.getBoundingClientRect();
    if (r.width < 120 || r.height < 16 || r.height > 140) continue;

    const kids = Array.from(row.children)
      .map((k) => ({ el: k, r: k.getBoundingClientRect() }))
      .filter((k) => k.r.width > 0 && k.r.height > 0)
      .sort((a, b) => a.r.x - b.r.x);
    if (kids.length < 3) continue;

    const used = kids.reduce((s, k) => s + k.r.width, 0);
    const free = r.width - used;
    const gaps = [];
    for (let i = 1; i < kids.length; i++) {
      const g = kids[i].r.x - (kids[i - 1].r.x + kids[i - 1].r.width);
      gaps.push({ g: Math.round(g), a: label(kids[i - 1].el), b: label(kids[i].el) });
    }
    const tight = gaps.filter((x) => x.g < tightGap);
    out.rows.push({
      cls: String(row.className).slice(0, 70),
      w: Math.round(r.width),
      kids: kids.length,
      free: Math.round(free),
      freePct: Math.round((free / r.width) * 100),
      tight,
      minGap: gaps.length ? Math.min(...gaps.map((x) => x.g)) : null,
    });

    if (row.scrollWidth > row.clientWidth + 1) {
      out.overflow.push({ cls: String(row.className).slice(0, 70), by: row.scrollWidth - row.clientWidth });
    }
  }

  // Text that is being cut off.
  for (const el of Array.from(document.querySelectorAll('span,div,button,h1,h2,h3,p,a'))) {
    const r = el.getBoundingClientRect();
    if (r.width < 24 || r.height < 8) continue;
    if (el.children.length > 0) continue;
    const txt = (el.textContent || '').trim();
    if (txt.length < 3) continue;
    if (el.scrollWidth > el.clientWidth + 1) {
      out.clipped.push({ text: txt.slice(0, 34), by: el.scrollWidth - el.clientWidth, w: Math.round(r.width) });
    }
  }

  if (isPhone) {
    for (const el of Array.from(document.querySelectorAll('button,a[href],[role="button"]'))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.width < touchMin || r.height < touchMin) {
        out.small.push({ label: label(el), w: Math.round(r.width), h: Math.round(r.height) });
      }
    }
  }
  return out;
};

const browser = await chromium.launch({ executablePath: exe });
if (SHOTS) fs.mkdirSync(SHOT_DIR, { recursive: true });

/** Put the app header into its error state, with the component's real classes. */
async function injectHeaderError(page) {
  return page.evaluate(() => {
    const header = document.querySelector('header');
    if (!header) return false;
    const cluster = header.lastElementChild;
    if (!cluster) return false;
    const s = document.createElement('span');
    s.setAttribute('role', 'alert');
    s.setAttribute('data-injected-error', '1');
    s.className = 'max-w-[120px] sm:max-w-[220px] truncate text-micro font-medium text-red-500';
    // A real one: this is the wake agent's own failure text.
    s.textContent = 'Microphone blocked: permission denied by the browser';
    cluster.insertBefore(s, cluster.children[cluster.children.length - 1]);
    return true;
  });
}

const CASES = [
  { name: 'desktop-1920', w: 1920, h: 1000, phone: false },
  { name: 'desktop-1440', w: 1440, h: 900, phone: false },
  { name: 'laptop-1280', w: 1280, h: 800, phone: false },
  { name: 'small-laptop-1024', w: 1024, h: 700, phone: false },
  { name: 'tablet-820', w: 820, h: 1180, phone: true },
  { name: 'phone-414', w: 414, h: 896, phone: true },
  { name: 'phone-390', w: 390, h: 844, phone: true },
  { name: 'phone-360', w: 360, h: 780, phone: true },
];

for (const c of CASES) {
  for (const chat of ['closed', 'open', 'half']) {
    // 'half' is the reported case: the panel dragged out to its maximum, which
    // usePanelLayout caps at half the viewport.
    if (chat === 'half' && c.phone) continue;

    const page = await browser.newPage({ viewport: { width: c.w, height: c.h } });
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await page.evaluate(([open, width]) => {
      localStorage.setItem('secretary-chat-panel-open', open);
      if (width) localStorage.setItem('secretary-panel-width', String(width));
    }, [chat === 'closed' ? 'false' : 'true', chat === 'half' ? Math.floor(c.w / 2) : chat === 'open' ? 400 : 0]);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2200);

    for (const withErr of [false, true]) {
      if (withErr) { await injectHeaderError(page); await page.waitForTimeout(350); }
      const m = await page.evaluate(MEASURE, { tightGap: TIGHT_GAP, touchMin: TOUCH_MIN, isPhone: c.phone });
      const tag = `${c.name} chat:${chat}${withErr ? ' +error' : ''}`;

      if (m.docOverflow) {
        note('HIGH', tag, `document scrolls sideways: ${m.docOverflow.scroll} > ${m.docOverflow.client} (+${m.docOverflow.scroll - m.docOverflow.client}px)`);
      }
      for (const o of m.overflow) note('HIGH', tag, `row overflows by ${o.by}px: .${o.cls}`);

      const headerRow = m.rows
        .filter((r) => r.cls.includes('items-center') && r.w > c.w * 0.3)
        .sort((a, b) => a.free - b.free)[0];
      if (headerRow) {
        const sev = headerRow.free < 0 ? 'HIGH' : headerRow.free < 24 ? 'MED' : 'INFO';
        note(sev, tag, `tightest control row: ${headerRow.free}px free (${headerRow.freePct}%) across ${headerRow.kids} controls, min gap ${headerRow.minGap}px`);
      }
      for (const r of m.rows) {
        for (const t of r.tight) {
          if (t.g <= 1) note('MED', tag, `controls touching (${t.g}px): "${t.a}" | "${t.b}"`);
        }
      }
      for (const cl of m.clipped.slice(0, 4)) {
        note('MED', tag, `text clipped by ${cl.by}px in a ${cl.w}px box: "${cl.text}"`);
      }
      if (m.small.length) {
        const worst = m.small.sort((a, b) => (a.w * a.h) - (b.w * b.h)).slice(0, 3);
        note('MED', tag, `${m.small.length} touch targets under ${TOUCH_MIN}px, worst: ` +
          worst.map((s) => `"${s.label}" ${s.w}x${s.h}`).join(', '));
      }

      if (SHOTS && (withErr || chat !== 'closed')) {
        await page.screenshot({ path: path.join(SHOT_DIR, `${c.name}_chat-${chat}${withErr ? '_error' : ''}.png`) });
      }
    }
    await page.close();
  }
}

await browser.close();

const order = { HIGH: 0, MED: 1, INFO: 2 };
findings.sort((a, b) => order[a.sev] - order[b.sev]);
console.log('\n================ CROWDING REPORT ================\n');
for (const sev of ['HIGH', 'MED', 'INFO']) {
  const rows = findings.filter((f) => f.sev === sev);
  if (!rows.length) continue;
  console.log(`--- ${sev} (${rows.length}) ---`);
  for (const f of rows) console.log(`  [${f.where}] ${f.what}`);
  console.log('');
}
console.log(`${findings.length} observations`);
if (SHOTS) console.log(`screenshots in ${SHOT_DIR}`);
