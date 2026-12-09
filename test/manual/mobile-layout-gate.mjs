/**
 * Pass/fail gate for mobile layout. For CSS work this is what a failing test
 * looks like: a measured threshold in a real phone-sized browser.
 *
 * Gates (each is a bug a user would hit, not a style opinion):
 *   G1 no route scrolls sideways        - document scrollWidth <= viewport + 1
 *   G2 the bottom nav fits the viewport - it is fixed left-0/right-0, so it
 *                                         stretches to the DOCUMENT width and
 *                                         silently pushes a tab off-screen
 *   G3 every bottom-nav tab is tappable - all items fully inside the viewport
 *   G4 no content is clipped unreachably- nothing extends past the shell's
 *                                         overflow-x-clip boundary
 *   G5 the app CHROME is thumb-sized     - every control in the header and the
 *                                         bottom nav has a >=44x44 HIT AREA
 *                                         (WCAG 2.5.5 / Apple HIG)
 *
 * G5 is scoped to the shell chrome ONLY -- the header and the bottom nav are on
 * every route and are the app's own furniture, so a size floor there is a
 * correctness rule. A page-wide 44px rule is a design decision nobody approved,
 * so page content stays in the reported-not-gated numbers below.
 *
 * G5 measures the HIT AREA, not the ink: it probes the four corners and the
 * centre of the required 44x44 box with elementFromPoint, so padding, a
 * min-w/min-h, or a `before:absolute before:-inset-*` overlay all count, while a
 * control whose neighbour or parent owns those pixels correctly fails.
 *
 *   G6 no two chrome controls overlap    - every pair of visible controls inside the
 *                                         header (and separately inside the bottom
 *                                         nav) must not intersect by more than 0.5px.
 *                                         Border boxes (getBoundingClientRect), NOT
 *                                         the ::before hit overlays; ancestor and
 *                                         descendant pairs are ignored. Each pair is
 *                                         reported by name with the overlap in px.
 *   G7 header controls stay in the header- every header control's box is fully inside
 *                                         the header's box and the viewport
 *                                         horizontally (0.5px tolerance)
 *   G8 pinch-zoom is not disabled        - the viewport meta must not carry
 *                                         maximum-scale < 5 or user-scalable=no.
 *                                         Checked once per run, not per route.
 *
 * Reported but not gated (judgement, not breakage): tap-target counts and
 * clipped text nodes.
 *
 * Every route runs at BOTH phone viewports, and output is labelled by viewport:
 *   430 wide - Playwright 'iPhone 15 Pro Max' (the 430 entry in this playwright
 *              version), viewport forced to 430x932 as measured on the phone
 *   375 wide - Playwright 'iPhone SE (3rd gen)' (plain 'iPhone SE' is 320 wide)
 *
 * Usage: node test/manual/mobile-layout-gate.mjs [--port 3001 | --origin <url>]
 *                                                [--engine webkit|chromium]
 *   --engine  default webkit (the owner's phone browser, iOS Brave, is WebKit).
 *             A missing webkit install fails fast: npx playwright install webkit
 *   --origin  full origin, e.g. http://127.0.0.1:5173 for a vite dev server;
 *             overrides --port
 */
import { chromium, webkit, devices } from 'playwright';

function flag(name) {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
}
const PORT = flag('--port') !== undefined ? Number(flag('--port')) : 3001;
const ORIGIN = (flag('--origin') ?? `http://127.0.0.1:${PORT}`).replace(/\/+$/, '');
const ENGINE = flag('--engine') ?? 'webkit';
if (ENGINE !== 'webkit' && ENGINE !== 'chromium') {
  console.error(`--engine must be webkit or chromium, got "${ENGINE}"`);
  process.exit(2);
}

const VIEWPORTS = [
  { label: '430', device: 'iPhone 15 Pro Max', viewport: { width: 430, height: 932 } },
  { label: '375', device: 'iPhone SE (3rd gen)', viewport: { width: 375, height: 667 } },
];
for (const v of VIEWPORTS) {
  if (!devices[v.device]) throw new Error(`playwright has no device "${v.device}"`);
}

const ROUTES = ['/youtube', '/', '/tasks', '/workspaces', '/files', '/agents',
  '/skills', '/prompts', '/memory', '/schedule', '/analytics', '/settings'];

let failures = 0;
const soft = [];
let currentVp = '';
const tally = {}; // `${vp}|${gateId}` -> { pass, fail }
function gate(route, name, ok, detail) {
  if (!ok) failures++;
  const key = `${currentVp}|${name.split(' ')[0]}`;
  tally[key] ??= { pass: 0, fail: 0 };
  tally[key][ok ? 'pass' : 'fail']++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}

function measure() {
  const vw = document.documentElement.clientWidth;
  const docW = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);

  const nav = Array.from(document.querySelectorAll('div,nav'))
    .find(d => String(d.className || '').includes('fixed bottom-0'));
  const navInfo = nav ? (() => {
    const r = nav.getBoundingClientRect();
    const items = Array.from(nav.querySelectorAll('a,button')).map(el => {
      const ir = el.getBoundingClientRect();
      return {
        label: (el.textContent || '').trim().slice(0, 14),
        right: Math.round(ir.right),
        inside: ir.right <= vw + 1 && ir.left >= -1,
      };
    });
    return { width: Math.round(r.width), items };
  })() : null;

  // Anything extending past a clipping ancestor is unreachable, not scrollable.
  const clippedAway = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.right <= vw + 1) continue;
    // An invisible element is not lost content. The CLOSED chat panel is parked
    // off-canvas with `visibility: hidden` (translateX(100%)), and once the
    // owner had a chat tab open its tab strip read as "a span loses 97px" on
    // every route (measured 2026-10-19). `visibility` inherits, so this skips
    // the whole closed panel and nothing a user can see.
    if (getComputedStyle(el).visibility === 'hidden') continue;
    let anc = el.parentElement, clipper = null;
    while (anc) {
      const ox = getComputedStyle(anc).overflowX;
      // A scrollable ancestor makes the overhang REACHABLE: the user swipes the
      // inner box. Stop there and clear the element -- treating a wide table
      // inside its own overflow-x-auto wrapper as "clipped" is a false positive,
      // and acting on it forces content to shrink that had a perfectly good
      // scroller already.
      if (ox === 'auto' || ox === 'scroll') break;
      if (ox === 'clip' || ox === 'hidden') {
        // TRUNCATION THAT LOOKS TRUNCATED is not lost content (ui/AGENTS.md,
        // "Truncation must look truncated"): a `truncate` box draws its own
        // ellipsis. Before the calm redesign every such box held bare text, so
        // this never fired; a meta line of nested spans (status . project .
        // "63d ago" in mono) inside one ellipsis box read as five clipped
        // spans on /tasks (2026-10-27). A bare overflow:hidden box, with no
        // ellipsis drawn, still fails.
        if (getComputedStyle(anc).textOverflow === 'ellipsis') break;
        const ar = anc.getBoundingClientRect();
        if (r.right > ar.right + 1) { clipper = Math.round(r.right - ar.right); }
        break;
      }
      anc = anc.parentElement;
    }
    if (clipper && !clippedAway.some(c => c.el.contains(el))) {
      clippedAway.push({ el, lostPx: clipper, tag: el.tagName.toLowerCase(), cls: String(el.className).slice(0, 60) });
    }
  }

  // G5: does a 44x44 box centred on this control actually belong to it?
  const TOUCH = 44;
  const probeInset = TOUCH / 2 - 1;
  function hitAreaOwned(el) {
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const pts = [[cx, cy],
      [cx - probeInset, cy - probeInset], [cx + probeInset, cy - probeInset],
      [cx - probeInset, cy + probeInset], [cx + probeInset, cy + probeInset]];
    for (const [x, y] of pts) {
      if (x < 0 || y < 0 || x >= vw || y >= window.innerHeight) return false;
      const hit = document.elementFromPoint(x, y);
      if (!hit || !(hit === el || el.contains(hit))) return false;
    }
    return true;
  }
  const chromeRoots = [document.querySelector('main > header'), nav].filter(Boolean);
  const chromeMisses = [];
  for (const root of chromeRoots) {
    for (const el of root.querySelectorAll('button,a,[role="button"],input,select')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (hitAreaOwned(el)) continue;
      chromeMisses.push({
        label: (el.getAttribute('aria-label') || el.textContent || el.title || el.tagName).trim().slice(0, 22),
        size: `${Math.round(r.width)}x${Math.round(r.height)}`,
      });
    }
  }

  // G6/G7: border-box geometry of the chrome controls. Not the ::before hit
  // overlays: those may extend past a control; the controls themselves may not
  // sit on top of each other.
  const SEL = 'button,a,[role="button"],input,select';
  const nameOf = el => (el.getAttribute('aria-label') || el.textContent || el.title || el.tagName).trim().slice(0, 28);
  const visible = el => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  const overlaps = [];
  for (const [area, root] of [['header', document.querySelector('main > header')], ['nav', nav]]) {
    if (!root) continue;
    const els = Array.from(root.querySelectorAll(SEL)).filter(visible);
    for (let i = 0; i < els.length; i++) {
      for (let j = i + 1; j < els.length; j++) {
        const a = els[i], b = els[j];
        if (a.contains(b) || b.contains(a)) continue;
        const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
        const ow = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
        const oh = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (ow > 0.5 && oh > 0.5) {
          overlaps.push({ area, a: nameOf(a), b: nameOf(b), ow: Math.round(ow * 10) / 10, oh: Math.round(oh * 10) / 10 });
        }
      }
    }
  }
  const headerEl = document.querySelector('main > header');
  const outside = [];
  if (headerEl) {
    const hr = headerEl.getBoundingClientRect();
    for (const el of Array.from(headerEl.querySelectorAll(SEL)).filter(visible)) {
      const r = el.getBoundingClientRect();
      const inHeader = r.left >= hr.left - 0.5 && r.right <= hr.right + 0.5 && r.top >= hr.top - 0.5 && r.bottom <= hr.bottom + 0.5;
      const inViewport = r.left >= -0.5 && r.right <= vw + 0.5;
      if (!inHeader || !inViewport) {
        outside.push({ label: nameOf(el), why: [!inHeader && 'outside header box', !inViewport && 'outside viewport'].filter(Boolean).join('+'), left: Math.round(r.left), right: Math.round(r.right) });
      }
    }
  }
  const viewportMeta = document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? null;

  let smallTargets = 0;
  for (const el of document.querySelectorAll('button,a,[role="button"],input,select')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.top > window.innerHeight || r.bottom < 0) continue;
    if (r.height < 40 || r.width < 40) smallTargets++;
  }
  let clippedText = 0;
  for (const el of document.querySelectorAll('h1,h2,h3,h4,p,span,div,td,th,label,button')) {
    if (el.children.length > 0) continue;
    if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0) clippedText++;
  }

  return {
    vw, docW, overflow: docW - vw, nav: navInfo,
    clippedAway: clippedAway.slice(0, 5).map(({ el, ...r }) => r),
    chromeMisses, chromeControls: chromeRoots.reduce((n, root) =>
      n + Array.from(root.querySelectorAll('button,a,[role="button"],input,select'))
        .filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).length, 0),
    smallTargets, clippedText, overlaps, outside, hasHeader: !!headerEl, viewportMeta,
  };
}

let browser;
try {
  browser = ENGINE === 'webkit'
    ? await webkit.launch({ headless: true })
    : await chromium.launch({
      channel: 'chrome', headless: true,
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
    });
} catch (err) {
  console.error(`cannot launch ${ENGINE}: ${err.message.split('\n')[0]}`);
  if (ENGINE === 'webkit') console.error('install it with: npx playwright install webkit');
  process.exit(2);
}

// G8 reads the viewport meta, which is the same on every route: check it once.
let g8Done = false;
function viewportMetaOk(content) {
  if (content === null) return { ok: false, detail: 'no <meta name="viewport">' };
  const bad = [];
  const max = /maximum-scale\s*=\s*([\d.]+)/i.exec(content);
  if (max && Number(max[1]) < 5) bad.push(`maximum-scale=${max[1]}`);
  if (/user-scalable\s*=\s*(no|0)/i.test(content)) bad.push('user-scalable=no');
  return { ok: bad.length === 0, detail: bad.length ? `${bad.join(', ')} in "${content}"` : `"${content}"` };
}

console.log(`engine ${ENGINE}, origin ${ORIGIN}`);
for (const v of VIEWPORTS) {
  console.log(`viewport ${v.label}: device "${v.device}" at ${v.viewport.width}x${v.viewport.height}`);
}

for (const vp of VIEWPORTS) {
  currentVp = vp.label;
  console.log(`\n===== viewport ${vp.label} =====`);
  for (const route of ROUTES) {
    const context = await browser.newContext({ ...devices[vp.device], viewport: vp.viewport, hasTouch: true });
    const page = await context.newPage();
    try {
      await page.goto(`${ORIGIN}${route}`, { waitUntil: 'commit', timeout: 20000 });
      // Desktop WebKit reserves a 6px scrollbar that iOS does not have (iOS
      // scrollbars overlay the page), so visualViewport.width read 424 of 430
      // and elementFromPoint returned null for the right-most 6px -- which made
      // G5 fail the header's last control for a pixel strip no phone has.
      // Measured 2026-10-19; hiding the scrollbar restores 430.
      await page.waitForTimeout(2600);
      await page.addStyleTag({ content: '::-webkit-scrollbar { display: none; }' });
      const m = await page.evaluate(measure);
      console.log(`\n[${vp.label}] ${route}  (viewport ${m.vw})`);
      gate(route, 'G1 does not scroll sideways', m.overflow <= 1, `overflow ${m.overflow}px`);
      if (m.nav) {
        gate(route, 'G2 bottom nav fits the viewport', m.nav.width <= m.vw + 1, `nav ${m.nav.width}px`);
        const off = m.nav.items.filter(i => !i.inside);
        gate(route, 'G3 every bottom-nav tab is reachable', off.length === 0,
          off.length ? `off-screen: ${off.map(i => i.label).join(', ')}` : `${m.nav.items.length} tabs`);
      }
      gate(route, 'G4 nothing is clipped out of reach', m.clippedAway.length === 0,
        m.clippedAway.length ? m.clippedAway.map(c => `<${c.tag}> loses ${c.lostPx}px`).join('; ') : '');
      gate(route, 'G5 chrome controls are 44x44', m.chromeMisses.length === 0,
        m.chromeMisses.length
          ? `${m.chromeMisses.length}/${m.chromeControls} too small: ` + m.chromeMisses.map(c => `${c.label} (${c.size})`).join(', ')
          : `${m.chromeControls} controls`);
      gate(route, 'G6 no two chrome controls overlap', m.overlaps.length === 0,
        m.overlaps.length
          ? `${m.overlaps.length} overlapping: ` + m.overlaps.map(o => `${o.area}: "${o.a}" over "${o.b}" by ${o.ow}x${o.oh}px`).join('; ')
          : 'none');
      gate(route, 'G7 header controls stay inside the header', m.hasHeader && m.outside.length === 0,
        !m.hasHeader ? 'no main > header found'
          : m.outside.length ? m.outside.map(o => `"${o.label}" ${o.why} (${o.left}..${o.right})`).join('; ') : '');
      if (!g8Done) {
        g8Done = true;
        const r = viewportMetaOk(m.viewportMeta);
        gate(route, 'G8 pinch-zoom is not disabled', r.ok, r.detail);
      }
      soft.push({ route: `[${vp.label}] ${route}`, smallTargets: m.smallTargets, clippedText: m.clippedText });
    } catch (err) {
      gate(route, 'route loads', false, err.message.split('\n')[0]);
    } finally {
      await context.close();
    }
  }
}
await browser.close();

console.log('\n--- reported, not gated ---');
for (const s of soft) console.log(`  ${s.route.padEnd(18)} tap targets <40px: ${String(s.smallTargets).padStart(3)}   clipped text nodes: ${s.clippedText}`);

console.log('\n--- summary: PASS/FAIL per gate per viewport ---');
for (const key of Object.keys(tally).sort()) {
  const [vp, g] = key.split('|');
  console.log(`  [${vp}] ${g.padEnd(4)} PASS ${tally[key].pass}  FAIL ${tally[key].fail}`);
}
console.log(`\n${failures === 0 ? 'ALL GATES PASS' : failures + ' GATE FAILURES'}`);
process.exit(failures === 0 ? 0 : 1);
