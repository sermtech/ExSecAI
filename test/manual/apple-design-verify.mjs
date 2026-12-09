/**
 * The browser check the apple-design repair (2026-08-16) shipped without.
 *
 * Four commits changed ~250 files on arguments made from source, tests and the
 * built stylesheet. Every one of those arguments is falsifiable in a real
 * browser and none of them had been put in front of one, so this drives the
 * REAL built client on a REAL server and measures the specific claims.
 *
 * It is a MEASUREMENT harness, not a screenshot tour. Screenshots are written
 * for the owner to look at, but the exit code comes from computed styles:
 *
 *   C1  every custom property referenced without a fallback RESOLVES
 *   C2  the surface fills invert with the theme, so a panel header is visible
 *       on the four light themes rather than being a white wash on white
 *   C3  no element draws a border in its TEXT colour -- the signature of the
 *       undefined-token bug, where border-color fell back to currentColor
 *   C4  every accent-filled button clears 4.5:1 against its foreground
 *   C5  .transition-press animates BOTH a colour property and transform, which
 *       is the whole point of it existing
 *   C6  Live Assist's column resize handles have a visible background
 *
 * Usage: node test/manual/apple-design-verify.mjs [--port 3994] [--shots]
 *
 * Run it against a THROWAWAY data root (test/manual/stream-hub-server.mjs),
 * never the owner's -- see the 2026-07-27 data-loss record.
 */
import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const portArg = process.argv.indexOf('--port');
const PORT = portArg > -1 ? Number(process.argv[portArg + 1]) : 3994;
const SHOTS = process.argv.includes('--shots');
const BASE = `http://127.0.0.1:${PORT}`;
const SHOT_DIR = path.join(HERE, '_apple-design');

const THEMES = [
  { id: 'midnight', light: false },
  { id: 'paper', light: true },
  { id: 'frost', light: true },
  { id: 'dawn', light: true },
  { id: 'sky', light: true },
  { id: 'ocean', light: false },
  { id: 'ember', light: false },
  { id: 'royal', light: false },
];

const ROUTES = ['/', '/files', '/prompts', '/workflows', '/ralph-loops', '/live-assist'];

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ' -- ' + detail : ''}`);
}

/** sRGB relative luminance, per WCAG 2.x. */
function luminance([r, g, b]) {
  const f = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrast(a, b) {
  const l1 = luminance(a), l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
/*
 * Handles BOTH serialisations, because the build emits both and assuming one
 * silently voids the check. A custom property's value comes back as AUTHORED
 * (and Lightning CSS minifies `rgba(255,255,255,0.02)` to `#ffffff05`), while
 * a computed background-color comes back as `rgba(...)`.
 *
 * The first version of this function only read `rgba(...)`, returned null for
 * the hex form, and the C2 caller treated null as "not dark ink" -- so the four
 * DARK themes passed vacuously while the four light ones failed against
 * perfectly correct values. Eight meaningless checks that read as 4/8 green.
 */
function parseRgb(s) {
  const v = String(s).trim();
  const m = v.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const p = m[1].split(/[,\s/]+/).filter(Boolean).map((x) => parseFloat(x));
    return { rgb: [p[0], p[1], p[2]], a: p.length > 3 ? p[3] : 1 };
  }
  const hex = v.match(/^#([0-9a-fA-F]{3,8})$/);
  if (hex) {
    let h = hex[1];
    if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
    const n = (i) => parseInt(h.slice(i * 2, i * 2 + 2), 16);
    return { rgb: [n(0), n(1), n(2)], a: h.length === 8 ? n(3) / 255 : 1 };
  }
  return null;
}
/** Flatten a translucent colour over an opaque backdrop. */
function over(fg, bg) {
  return fg.rgb.map((c, i) => Math.round(c * fg.a + bg[i] * (1 - fg.a)));
}

/*
 * Playwright 1.58.2 wants headless-shell build 1208, which is not on this
 * machine; builds 1223-1234 are. Rather than pull another download, point at
 * the newest FULL chromium already installed -- and fail loudly if the guess is
 * wrong, because a harness that silently falls back to some other browser is
 * exactly the unvalidated instrument this repo keeps getting burned by.
 */
const PW_ROOT = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
const candidates = fs.existsSync(PW_ROOT)
  ? fs.readdirSync(PW_ROOT)
      .filter((d) => /^chromium-\d+$/.test(d))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
      .map((d) => path.join(PW_ROOT, d, 'chrome-win64', 'chrome.exe'))
      .filter((p) => fs.existsSync(p))
  : [];
if (!candidates.length) {
  console.error('No installed chromium found under ' + PW_ROOT + '. Run: npx playwright install chromium');
  process.exit(2);
}
console.log('browser: ' + candidates[0] + '\n');
const browser = await chromium.launch({ executablePath: candidates[0] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => check('no page error', false, String(e).slice(0, 120)));

if (SHOTS) fs.mkdirSync(SHOT_DIR, { recursive: true });

/*
 * C0 -- VALIDATE THE INSTRUMENT BEFORE TRUSTING IT.
 *
 * This whole harness rests on one assumption: that an UNDEFINED custom property
 * is distinguishable, from JS, from a defined one. If it were not, every C1/C6
 * pass below would be vacuous. So prove it first, on this exact browser, by
 * setting a background to a token that deliberately does not exist and
 * confirming it collapses to transparent -- which is the precise failure that
 * made Live Assist's resize handles invisible for months.
 */
await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(600);
const instrument = await page.evaluate(() => {
  const d = document.createElement('div');
  d.style.width = '20px'; d.style.height = '20px';
  d.style.backgroundColor = 'var(--definitely-not-a-real-token)';
  d.style.border = '1px solid var(--definitely-not-a-real-token)';
  d.style.color = 'rgb(1, 2, 3)';
  document.body.appendChild(d);
  const cs = getComputedStyle(d);
  const out = { bg: cs.backgroundColor, border: cs.borderTopColor, color: cs.color };
  d.remove();
  return out;
});
check('C0 undefined token collapses background to transparent',
  instrument.bg === 'rgba(0, 0, 0, 0)', `got ${instrument.bg}`);
check('C0 undefined token falls border back to currentColor',
  instrument.border === instrument.color,
  `border=${instrument.border} color=${instrument.color}`);

// ---------------------------------------------------------------------------
// C1: every var(--token) used without a fallback resolves to something.
// ---------------------------------------------------------------------------
const TOKENS = [
  'bg-primary', 'bg-secondary', 'bg-tertiary', 'bg-input',
  'border-default', 'border-hover', 'border-focus',
  'text-primary', 'text-secondary', 'text-tertiary', 'text-muted',
  'accent-primary', 'accent-primary-hover', 'accent-subtle',
  'nav-hover-bg', 'nav-active-bg',
  'surface-wash', 'surface-strong', 'on-accent', 'font-mono-stack',
  'status-success', 'status-warning', 'status-error', 'status-info',
];

for (const theme of THEMES) {
  await page.addInitScript((t) => {
    try { localStorage.setItem('theme', t); } catch { /* private mode */ }
  }, theme.id);
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);

  const resolved = await page.evaluate((tokens) => {
    const cs = getComputedStyle(document.documentElement);
    const out = {};
    for (const t of tokens) out[t] = cs.getPropertyValue('--' + t).trim();
    return { tokens: out, theme: document.documentElement.getAttribute('data-theme'), light: document.documentElement.classList.contains('light') };
  }, TOKENS);

  const empty = Object.entries(resolved.tokens).filter(([, v]) => !v).map(([k]) => k);
  check(`C1 [${theme.id}] all tokens resolve`, empty.length === 0 && resolved.theme === theme.id,
    empty.length ? 'empty: ' + empty.join(', ') : `data-theme=${resolved.theme} light=${resolved.light}`);

  // C2: the surface fills must INVERT. A white wash on a near-white page is the
  // exact bug the sweep existed to remove.
  // An UNPARSEABLE value must fail, never coast: a null here previously made
  // the dark themes pass by accident.
  const wash = parseRgb(resolved.tokens['surface-wash']);
  const isDarkInk = wash ? wash.rgb[0] < 128 : null;
  check(`C2 [${theme.id}] surface-wash ink matches theme`,
    isDarkInk !== null && (theme.light ? isDarkInk : !isDarkInk),
    `${resolved.tokens['surface-wash']} -> ${wash ? `rgb(${wash.rgb}) a=${wash.a.toFixed(3)}` : 'UNPARSEABLE'} on a ${theme.light ? 'light' : 'dark'} theme`);
}

// ---------------------------------------------------------------------------
// C3-C6: walk the real routes.
// ---------------------------------------------------------------------------
for (const theme of THEMES) {
  await page.addInitScript((t) => {
    try { localStorage.setItem('theme', t); } catch { /* private mode */ }
  }, theme.id);

  for (const route of ROUTES) {
    await page.goto(BASE + route, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1400);

    const probe = await page.evaluate(() => {
      const out = { currentColorBorders: [], accentFills: [], press: null, dragHandles: [], scanned: 0 };
      const els = Array.from(document.querySelectorAll("*"));
      out.scanned = els.length;

      const pageBg = getComputedStyle(document.body).backgroundColor;

      /*
       * Resolve --accent-primary to the SAME serialisation the browser reports
       * for background-color. Comparing the raw token text against a computed
       * value never matches -- the token is authored `#5e81ac` and the computed
       * value is `rgb(94, 129, 172)` -- which made the first version of this
       * check find zero buttons on every route and pass by finding nothing.
       */
      const probeEl = document.createElement('div');
      probeEl.style.backgroundColor = 'var(--accent-primary)';
      document.body.appendChild(probeEl);
      const accentComputed = getComputedStyle(probeEl).backgroundColor;
      probeEl.remove();
      out.accentComputed = accentComputed;

      for (const el of els) {
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;

        // C3: a border drawn in EXACTLY the element's text colour, on a box big
        // enough to be structural. That is what an undefined --border-* token
        // produced, because border-color's initial value is currentColor.
        const bw = parseFloat(cs.borderTopWidth) || parseFloat(cs.borderLeftWidth) || 0;
        if (bw > 0 && bw <= 3 && r.width > 80 && r.height > 24) {
          if (cs.borderTopColor === cs.color && cs.borderTopColor !== 'rgba(0, 0, 0, 0)') {
            out.currentColorBorders.push({
              tag: el.tagName.toLowerCase(),
              cls: String(el.className).slice(0, 90),
              color: cs.color,
            });
          }
        }

        // C4: anything filled with the accent, checked against its own text.
        // Only leaf-ish nodes with their own visible text, so a wrapper does not
        // get credited with a descendant's label.
        if (cs.backgroundColor === accentComputed) {
          /*
           * Take the INNERMOST accent-filled box that carries text. Requiring a
           * direct text child was too strict and skipped every button whose
           * label sits in a `<span class="hidden sm:inline">` -- which is most
           * of them here, and which made two routes report "0 filled". Excluding
           * ancestors of another accent box is what stops a wrapper being
           * credited with its children's labels.
           */
          const text = (el.textContent || '').trim();
          const hasAccentDescendant = Array.from(el.querySelectorAll('*'))
            .some((d) => getComputedStyle(d).backgroundColor === accentComputed);
          if (text.length > 0 && !hasAccentDescendant) {
            out.accentFills.push({ bg: cs.backgroundColor, fg: cs.color, text: text.slice(0, 28) });
          }
        }

        // C5
        if (!out.press && el.classList.contains('transition-press')) {
          out.press = cs.transitionProperty;
        }

        /*
         * C6: drag handles. Two DIFFERENT things live under `cursor:col-resize`
         * and the first version of this harness conflated them, failing 48
         * times against working code -- the same unvalidated-instrument trap
         * this repo's log records seven times already.
         *
         * `.panel-resize-handle` is a deliberately TRANSPARENT 5px hit strip
         * whose visible 1px line lives on `::after:hover`. Transparent is
         * correct there; what matters is that it is wide enough to grab and
         * that it carries touch-action:none, without which the browser claims
         * the gesture for scrolling and pointermove stops arriving.
         */
        if (cs.cursor === 'col-resize') {
          out.dragHandles.push({
            kind: el.classList.contains('panel-resize-handle') ? 'hit-strip' : 'visible-divider',
            bg: cs.backgroundColor,
            w: Math.round(r.width),
            touch: cs.touchAction,
          });
        }
      }
      out.pageBg = pageBg;
      return out;
    });

    // Always emits a line. A silent check that only speaks when it finds
    // something is indistinguishable from a check that found nothing because it
    // was broken -- which is exactly what happened to C4's first version.
    check(`C3 [${theme.id}]${route} no currentColor borders`,
      probe.currentColorBorders.length === 0,
      probe.currentColorBorders.length
        ? `${probe.currentColorBorders.length}x e.g. ${probe.currentColorBorders[0].cls}`
        : `${probe.scanned} elements scanned, 0 offenders`);

    let worst = null;
    for (const a of probe.accentFills) {
      const bg = parseRgb(a.bg), fg = parseRgb(a.fg), page0 = parseRgb(probe.pageBg);
      if (!bg || !fg) continue;
      const bgFlat = over(bg, page0 ? page0.rgb : [0, 0, 0]);
      const fgFlat = over(fg, bgFlat);
      const ratio = contrast(fgFlat, bgFlat);
      if (!worst || ratio < worst.ratio) worst = { ratio, ...a };
    }
    check(`C4 [${theme.id}]${route} accent contrast (${probe.accentFills.length} filled)`,
      probe.accentFills.length > 0 && worst !== null && worst.ratio >= 4.5,
      worst
        ? `worst ${worst.ratio.toFixed(2)}:1 on "${worst.text}" (${worst.fg} on ${worst.bg})`
        : `NO accent-filled elements found (accent computes to ${probe.accentComputed})`);

    if (probe.press) {
      const p = probe.press;
      const ok = /transform/.test(p) && /color/.test(p);
      check(`C5 [${theme.id}]${route} transition-press covers colour+transform`, ok, p.slice(0, 90));
    }

    for (const h of probe.dragHandles) {
      if (h.kind === 'hit-strip') {
        check(`C6a [${theme.id}]${route} chat resize strip grabbable by touch`,
          h.touch === 'none' && h.w >= 5, `w=${h.w}px touch-action=${h.touch}`);
      } else {
        const c = parseRgb(h.bg);
        check(`C6b [${theme.id}]${route} divider visible`, !!(c && c.a > 0.02),
          `bg=${h.bg} w=${h.w}px touch-action=${h.touch}`);
      }
    }

    /*
     * Live Assist's three-column dividers only exist once a session is ACTIVE,
     * which a fresh throwaway data root has no way to produce. Probing the class
     * directly is the honest substitute: it measures the exact class string the
     * page uses, resolved by the real built stylesheet in the real browser --
     * which is precisely the claim under test (the token used to be undefined,
     * so this rendered transparent and the handle was invisible).
     */
    if (route === '/live-assist') {
      const probed = await page.evaluate(() => {
        const d = document.createElement('div');
        d.className = 'w-1 bg-[var(--border-hover)] touch-none';
        document.body.appendChild(d);
        const cs = getComputedStyle(d);
        const out = { bg: cs.backgroundColor, w: cs.width, touch: cs.touchAction };
        d.remove();
        return out;
      });
      const c = parseRgb(probed.bg);
      check(`C6c [${theme.id}] live-assist divider class resolves visibly`,
        !!(c && c.a > 0.02), `bg=${probed.bg} w=${probed.w} touch-action=${probed.touch}`);
    }

    if (SHOTS && (theme.id === 'midnight' || theme.light)) {
      const name = `${theme.id}${route.replace(/\//g, '_') || '_root'}.png`;
      await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: false });
    }
  }
}

await browser.close();

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (SHOTS) console.log(`screenshots in ${SHOT_DIR}`);
process.exit(failed.length ? 1 : 0);
