/**
 * The layout gate: the app header and the chat header must FIT, at every width
 * and in every chat-panel state.
 *
 * Written from measurements taken on 2026-08-16, when the owner reported the
 * header was "crammed, especially when error messages are present" and that the
 * chat icons crowd at half screen. Both were real, and both came from the same
 * mistake -- a control row marked `shrink-0` that refuses to compress, so when
 * space runs out it crushes its neighbour and runs off-screen instead of
 * adapting. Worst case measured: at 1440 with the chat panel at half screen the
 * header had 480px and its right cluster wanted 1018px, the left cluster was
 * squeezed to ZERO width (the Quick chip drew on top of the clock) and Run Now
 * sat 158px past the right edge, unreachable.
 *
 * The invariants:
 *   L1  the document never scrolls sideways
 *   L2  the header's left cluster is never crushed to nothing
 *   L3  no header control extends past the viewport's right edge
 *   L4  the chat header's control row is never asked to hold more than it has
 *   L5  every header control on a phone meets the 44px touch floor
 *
 * A RESPONSIVE HEADER CANNOT BE BUILT ON VIEWPORT BREAKPOINTS HERE, which is
 * why this gate varies the chat panel and not just the window: `main-content`
 * takes a margin-right equal to the docked panel, so the header's width is
 * viewport MINUS sidebar MINUS panel. At 1440 with the panel open the header is
 * 480px wide while every `sm:`/`md:`/`lg:` rule still believes it has 1440.
 *
 * Usage: node test/manual/ui-layout-gate.mjs [--port 3001] [--shots]
 * Read-only: it navigates, measures and screenshots. Nothing is saved or sent.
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
const SHOT_DIR = path.join(HERE, '_ui-layout');
const TOUCH_MIN = 44;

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

const PROBE = ({ touchMin, isPhone }) => {
  const out = {};
  const vw = document.documentElement.clientWidth;
  out.docOver = document.documentElement.scrollWidth - vw;

  const header = document.querySelector('header');
  if (header) {
    const left = header.firstElementChild;
    const lr = left ? left.getBoundingClientRect() : null;
    const leftKids = left
      ? [...left.children].filter((k) => {
          const b = k.getBoundingClientRect();
          return b.width > 0 && b.height > 0;
        }).length
      : 0;
    out.left = lr ? { w: Math.round(lr.width), kids: leftKids } : null;

    out.past = [];
    for (const el of header.querySelectorAll('*')) {
      const b = el.getBoundingClientRect();
      if (b.width === 0 || b.height === 0) continue;
      if (getComputedStyle(el).visibility === 'hidden') continue;
      if (b.right > vw + 1) {
        out.past.push({
          t: (el.getAttribute('title') || el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 26),
          by: Math.round(b.right - vw),
        });
      }
    }

    /*
     * L5 probes the HIT AREA, not the box. This codebase deliberately grows a
     * control's reachable area with a transparent `::before` overlay rather
     * than its ink, because a 44px-tall control inside a 48px header is visual
     * bloat -- there is a long comment in Layout.tsx saying so. Measuring
     * getBoundingClientRect would therefore flag controls that a finger can
     * already hit perfectly well, and "fixing" them would undo a deliberate
     * decision. So: sample the four corners of a 44x44 box centred on the
     * control and ask the document what is actually there.
     */
    out.small = [];
    if (isPhone) {
      const half = touchMin / 2;
      for (const el of header.querySelectorAll('button,a[href],[role="button"]')) {
        const b = el.getBoundingClientRect();
        if (b.width === 0 || b.height === 0) continue;
        if (getComputedStyle(el).visibility === 'hidden') continue;
        const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
        const corners = [
          [cx - half + 1, cy - half + 1], [cx + half - 1, cy - half + 1],
          [cx - half + 1, cy + half - 1], [cx + half - 1, cy + half - 1],
        ];
        const misses = corners.filter(([x, y]) => {
          if (x < 0 || y < 0 || x > vw || y > document.documentElement.clientHeight) return true;
          const hit = document.elementFromPoint(x, y);
          return !hit || !(hit === el || el.contains(hit) || hit.contains(el));
        }).length;
        if (misses > 0) {
          out.small.push({
            t: (el.getAttribute('title') || el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 24),
            w: Math.round(b.width), h: Math.round(b.height), misses,
          });
        }
      }
    }
  }

  // Chat header: any flex row asked to hold more than its box.
  const hdr = [...document.querySelectorAll('div')]
    .find((d) => /^h-11 lg:h-10 flex items-center gap-1 px-3/.test(d.className));
  out.chat = null;
  if (hdr) {
    const over = [];
    const walk = (el) => {
      const cs = getComputedStyle(el);
      if (cs.display === 'flex' && !cs.flexDirection.startsWith('column')) {
        const kids = [...el.children].map((k) => k.getBoundingClientRect()).filter((k) => k.width > 0);
        if (kids.length >= 3) {
          const sum = kids.reduce((s, k) => s + k.width, 0);
          const bw = el.getBoundingClientRect().width;
          if (sum > bw + 1) over.push({ n: kids.length, needs: Math.round(sum), box: Math.round(bw) });
        }
      }
      [...el.children].forEach(walk);
    };
    walk(hdr);
    out.chat = { w: Math.round(hdr.getBoundingClientRect().width), over };
  }
  return out;
};

const CASES = [
  { name: '1920', vw: 1920, vh: 1000, phone: false, panels: [0, 400, 960] },
  { name: '1440', vw: 1440, vh: 900, phone: false, panels: [0, 400, 720] },
  { name: '1280', vw: 1280, vh: 800, phone: false, panels: [0, 400, 640] },
  { name: '1024', vw: 1024, vh: 700, phone: false, panels: [0, 400, 512] },
  { name: '820', vw: 820, vh: 1180, phone: true, panels: [0, 400] },
  { name: '414', vw: 414, vh: 896, phone: true, panels: [0] },
  { name: '390', vw: 390, vh: 844, phone: true, panels: [0] },
  { name: '360', vw: 360, vh: 780, phone: true, panels: [0] },
];

const browser = await chromium.launch({ executablePath: exe });
if (SHOTS) fs.mkdirSync(SHOT_DIR, { recursive: true });

/*
 * L0 -- VALIDATE THE INSTRUMENT. If the probe cannot see an overflow that is
 * definitely there, every pass below is worthless. An 800px block is appended
 * to the header, the probe must report it, and it is then removed.
 */
{
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2200);
  await page.evaluate(() => {
    const d = document.createElement('div');
    d.id = 'probe-overflow';
    // min-width AND flex-shrink:0 -- the header is now genuinely shrinkable, so
    // a merely wide element gets absorbed and the probe sees nothing. It must be
    // something that CANNOT compress, or L0 stops proving anything. (It did
    // exactly that on the first run after the fix landed.)
    // 3000px, not 800: the header's LEFT cluster is shrinkable, so a merely
    // wide element is absorbed by crushing that instead of overflowing -- which
    // is the app behaving sensibly, and made two earlier versions of this check
    // report "no overflow" and fail. The probe has to exceed the whole header.
    d.style.cssText = 'min-width:3000px;width:3000px;height:10px;flex:0 0 3000px;background:transparent';
    document.querySelector('header').appendChild(d);
  });
  await page.waitForTimeout(250);
  const seen = await page.evaluate(PROBE, { touchMin: TOUCH_MIN, isPhone: false });
  check('L0 the probe detects a deliberate overflow',
    seen.docOver > 0 || seen.past.length > 0,
    `docOver=${seen.docOver}px, ${seen.past.length} controls past the edge`);
  await page.evaluate(() => document.getElementById('probe-overflow')?.remove());
  await page.close();
}

for (const c of CASES) {
  for (const panel of c.panels) {
    const page = await browser.newPage({ viewport: { width: c.vw, height: c.vh } });
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await page.evaluate(([open, w]) => {
      localStorage.setItem('secretary-chat-panel-open', open);
      if (w) localStorage.setItem('secretary-panel-width', String(w));
    }, [panel ? 'true' : 'false', panel]);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2300);

    const tag = `${c.name}${panel ? `/chat${panel}` : ''}`;
    const m = await page.evaluate(PROBE, { touchMin: TOUCH_MIN, isPhone: c.phone });

    check(`L1 [${tag}] no sideways document scroll`, m.docOver <= 1, `+${m.docOver}px`);

    if (m.left) {
      check(`L2 [${tag}] header left cluster not crushed`,
        m.left.kids === 0 || m.left.w > 0, `${m.left.w}px wide, ${m.left.kids} visible children`);
    }
    check(`L3 [${tag}] no header control past the right edge`, m.past.length === 0,
      m.past.length ? m.past.map((p) => `"${p.t}" +${p.by}px`).join(', ') : 'all inside');

    if (m.chat) {
      check(`L4 [${tag}] chat header row fits its box`, m.chat.over.length === 0,
        m.chat.over.length
          ? m.chat.over.map((o) => `${o.n} controls need ${o.needs} in ${o.box}`).join('; ')
          : `header ${m.chat.w}px, all rows fit`);
    }
    if (c.phone) {
      check(`L5 [${tag}] header controls meet ${TOUCH_MIN}px`, m.small.length === 0,
        m.small.length ? m.small.map((s) => `"${s.t}" ${s.w}x${s.h} ${s.misses}/4 corners miss`).join(", ") : "all reachable at 44px");
    }

    if (SHOTS) await page.screenshot({ path: path.join(SHOT_DIR, `${c.name}${panel ? `_chat${panel}` : ''}.png`) });
    await page.close();
  }
}

await browser.close();
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) {
  console.log('\nFAILURES:');
  for (const f of failed) console.log(`  ${f.name} -- ${f.detail}`);
}
if (SHOTS) console.log(`\nscreenshots in ${SHOT_DIR}`);
process.exit(failed.length ? 1 : 0);
