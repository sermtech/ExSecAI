/**
 * Page-wide phone touch-target instrument (docs/design/DESIGN-SYSTEM.md section 8,
 * Rules H1-H4, and section 14 item 3). A RATCHET instrument, not yet a gate: it
 * exits 0 unless a --max-* flag is given.
 *
 * Why this is separate from mobile-layout-gate.mjs: that script gates the app
 * CHROME (`main > header` and the fixed bottom nav), which is on every route and
 * already passes. This one measures PAGE CONTENT, which today fails by the
 * hundred; mixing the two would turn a green chrome gate red for a known, owned
 * backlog. Chrome is therefore EXCLUDED here and stays mobile-layout-gate's.
 *
 * Scope per route: every interactive element inside `main`, outside `main > header`
 * and the bottom nav:
 *   button, a[href], [role=button|tab|menuitem|switch|checkbox],
 *   input:not([type=hidden]), select, textarea, summary
 *
 * Skipped (not counted at all):
 *   - computed `visibility: hidden` on the element or any ancestor
 *   - zero-size boxes (display:none, collapsed)
 *   - boxes entirely outside the viewport horizontally (off-canvas drawers)
 *   - INLINE TEXT LINKS: an <a> whose enclosing block (walking up through inline
 *     parents) holds non-whitespace text outside any link, i.e. a link inside a
 *     sentence or beside a label such as `<strong>On this PC:</strong> <a>` (WCAG
 *     2.5.8 inline exception). A block that is ONLY links (`<li><a>x</a></li>`) is
 *     counted: it is a tap target (MarkdownView marks it `data-link-row`)
 *   - anything inside `.fc` (the FullCalendar month GRID, a documented exception in
 *     components/ui/AGENTS.md) EXCEPT its toolbar (`.fc-toolbar`), which is counted
 *   - DELIBERATELY HIDDEN while clipped away (see `clipped` below): inside
 *     `[aria-hidden=true]` or `[inert]`, or under a container collapsed on purpose
 *     with `max-height: 0` / `max-width: 0` (an animated closed disclosure).
 *
 * CLIPPED AWAY is COUNTED, as `clipped` (since 2026-10-21): a visible, nonzero box
 * that passed every skip above but has no area left inside its NON-scrolling
 * clipping ancestors (`overflow: hidden|clip`) BELOW its nearest scroller. Nothing
 * can bring it into reach (a clip above a scroller is undone by scrolling it, so
 * that is not counted). An absolute/fixed box is only clipped by ancestors at or
 * above its containing block, as in CSS. Such a control is not measured for the
 * other metrics (it has no visible area). This used to be SKIPPED silently, and the
 * chat header's "More options" kebab -- squeezed to 0px by a long chat title, the
 * only path to Voice settings on a phone -- passed the gate while unreachable.
 *
 * Clipped by a SCROLLER (`overflow: auto|scroll`), a box is still COUNTED -- a
 * transcript row scrolled out of sight is reachable by scrolling, so its size,
 * hover-only state and hit area (the under44 pass scrolls it into view) all count.
 * What changes is overlap/spacing: it is compared on the VISIBLE part of each box,
 * and a box fully scrolled out is compared only with boxes out of the same scroller
 * (they move together). Before this, a row scrolled up under a header was counted
 * as overlapping that header's tabs (/workspaces/:id at 430: 5 such overlaps).
 *
 * --chat measures the CHAT PANEL instead of `main`: after load it dispatches
 * `exsecai:open-chat-panel` (lib/chat-open.ts, the event the app's own callers use),
 * waits, and scopes every metric to the panel (the parent of `[data-testid=chat-panes]`).
 * The panel is a fixed overlay above `main`, so `main`'s header/nav exclusions do not
 * apply; the panel's own header is part of the surface and is counted. Read-only: it
 * opens the panel and touches nothing in it. Rows print as `<route> (chat)`.
 * --chat-tab N (implies --chat) then taps the panel's Nth tab (0 = General), so a
 * conversation with message actions is on screen -- a fresh browser's General chat
 * is empty. Activating a tab PUTs `chat_tabs` to /api/settings, so in chat mode
 * every non-GET /api request is answered 204 LOCALLY and never reaches the server.
 * --chat-click <name> then taps the panel button with that accessible name, e.g.
 * "Chats" or "Files" (the phone sheets). Name only openers -- never Send/Rewind.
 * When the panel holds an open `aria-modal` dialog (a phone sheet), only that
 * dialog is measured: the chat under it is covered and cannot be reached.
 *
 * OPENED SURFACES: a route written `<path>+<name>[+<name>...]` loads <path>, then
 * taps, in order, the button with each accessible name (exact match), before
 * measuring -- for a surface that is collapsed or closed on load, e.g.
 * `/settings+Voice settings+Sound cleanup and detection` opens the Voice settings
 * panel and then that disclosure. After the first tap, later names are looked up inside the
 * open `aria-modal` dialog when there is one. Name only openers and disclosures,
 * never a control that changes a value. As in chat mode, every non-GET /api
 * request on such a route is answered 204 LOCALLY, so a mis-aimed tap writes
 * nothing. A name that matches no button fails the route (ERROR), so a renamed
 * opener cannot silently measure the closed page.
 * In EVERY non-chat mode, an open visible `aria-modal` dialog is what is measured
 * (the page under it is covered); on a plain route none is open at load.
 *
 * Metrics per route:
 *   total       - targets measured
 *   under44     - the 44x44 box centred on the target is not OWNED by it. NOT
 *                 counted for a target inside `[data-touch-dense]` (a dense list row
 *                 the owner keeps at desktop density on touch, ui/touch.ts DENSE_HIT);
 *                 those are reported as `dense` instead, and every other metric
 *                 still applies to them. Same
 *                 method as mobile-layout-gate G5: elementFromPoint at the centre
 *                 and four corners (inset 21px) must return the target or a
 *                 descendant, so padding, min-size and ::before overlays count,
 *                 while a neighbour or parent owning those pixels fails. Each target
 *                 is scrolled to the centre of the viewport first, because
 *                 elementFromPoint sees only what is on screen. WebKit hit-tests the
 *                 ROUNDED shape, so a rounded 44px button without a square
 *                 border-box layer fails here (and does on a phone).
 *   under24     - border box < 24 in either dimension AND failing the WCAG 2.5.8
 *                 spacing exception: a 24px circle centred on it intersects another
 *                 target's box, or another undersized target's circle
 *   overlaps    - pairs of target border boxes intersecting > 0.5px both ways
 *                 (ancestor/descendant pairs ignored)
 *   smallInputs - text-entry input/select/textarea with computed font-size < 16px
 *                 (iOS zooms the page on focus). Checkbox, radio, range, file,
 *                 color and button-type inputs are not text entry and are excluded.
 *   hoverOnly   - target with nonzero size whose own opacity, or that of an ancestor
 *                 within 3 levels, is 0 at rest: on touch there is no hover to
 *                 reveal it (Rule H4). Measured at rest; no hover is simulated.
 *   overflowX   - document scrollWidth - clientWidth
 *   clipped     - controls clipped to nothing by a non-scrolling ancestor (above):
 *                 drawn, sized, not hidden, and unreachable
 *   unmeasured  - targets that detached or vanished while being scrolled to (a
 *                 virtual list re-rendering); reported so a drop in total is visible
 *
 * Geometry for under24/overlaps is taken in ONE snapshot before any scrolling, so
 * every pair is compared in the same layout. The hit-area pass scrolls afterwards.
 *
 * Viewports, engine and the scrollbar workaround follow mobile-layout-gate.mjs:
 * 430x932 'iPhone 15 Pro Max' and 375x667 'iPhone SE (3rd gen)', WebKit by default,
 * and `::-webkit-scrollbar { display: none }` injected AFTER load because desktop
 * WebKit reserves a 6px scrollbar a phone does not have.
 *
 * Usage: node test/manual/touch-target-gate.mjs [--routes /prompts,/schedule]
 *          [--port 3001 | --origin <url>] [--engine webkit|chromium]
 *          [--chat] [--chat-tab N] [--chat-click <name>] [--json out.json] [--max-under24 N] [--max-under44 N]
 *          [--max-overlaps N] [--max-small-inputs N] [--max-hover-only N]
 *          [--max-overflow-x N] [--max-clipped N]
 * `--gate` is shorthand for EVERY --max-* at 0 over every route P3 migrated --
 * the form `npm run gate:phone` (client package.json) uses.
 * With any --max-* flag, exits 1 when that metric exceeds N on any route/viewport.
 * Exit 2 = could not launch the browser or a bad flag.
 */
import { chromium, webkit, devices } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

function flag(name) {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
}
function intFlag(name) {
  const v = flag(name);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) {
    console.error(`${name} must be a non-negative integer, got "${v}"`);
    process.exit(2);
  }
  return n;
}
const PORT = flag('--port') !== undefined ? Number(flag('--port')) : 3001;
const ORIGIN = (flag('--origin') ?? `http://127.0.0.1:${PORT}`).replace(/\/+$/, '');
const ENGINE = flag('--engine') ?? 'webkit';
if (ENGINE !== 'webkit' && ENGINE !== 'chromium') {
  console.error(`--engine must be webkit or chromium, got "${ENGINE}"`);
  process.exit(2);
}
const JSON_OUT = flag('--json');
const CHAT = process.argv.includes('--chat') || flag('--chat-tab') !== undefined;
const CHAT_TAB = intFlag('--chat-tab');
const CHAT_CLICK = flag('--chat-click');
if (CHAT_CLICK !== undefined && !CHAT) { console.error('--chat-click needs --chat'); process.exit(2); }
// --gate: every limit at 0 unless a --max-* flag overrides it.
const GATE = process.argv.includes('--gate');
const LIMITS = {
  under24: (intFlag('--max-under24') ?? (GATE ? 0 : undefined)),
  under44: (intFlag('--max-under44') ?? (GATE ? 0 : undefined)),
  overlaps: (intFlag('--max-overlaps') ?? (GATE ? 0 : undefined)),
  smallInputs: (intFlag('--max-small-inputs') ?? (GATE ? 0 : undefined)),
  hoverOnly: (intFlag('--max-hover-only') ?? (GATE ? 0 : undefined)),
  overflowX: (intFlag('--max-overflow-x') ?? (GATE ? 0 : undefined)),
  clipped: (intFlag('--max-clipped') ?? (GATE ? 0 : undefined)),
};

const VIEWPORTS = [
  { label: '430', device: 'iPhone 15 Pro Max', viewport: { width: 430, height: 932 } },
  { label: '375', device: 'iPhone SE (3rd gen)', viewport: { width: 375, height: 667 } },
];
for (const v of VIEWPORTS) {
  if (!devices[v.device]) throw new Error(`playwright has no device "${v.device}"`);
}

const DEFAULT_ROUTES = ['/youtube', '/', '/tasks', '/workspaces', '/files', '/agents',
  '/skills', '/prompts', '/memory', '/schedule', '/analytics', '/settings'];
// Every route P3 migrated: the defaults plus the three mobile-layout-gate
// does not visit. `--gate` measures these unless --routes is given.
// P5 (2026-10-20) added the list routes that carry no record id. Detail routes
// (a task, a council, a workflow, a workspace) are deliberately NOT here: their
// ids are the owner's data, and a deleted record would fail the gate for a
// reason that has nothing to do with the UI. Measure those by hand with
// --routes when you change them.
// Opened surfaces (the `+` form, see the header): the Voice settings panel is
// collapsed behind a button on /settings, so the plain route never measured it
// (found 2026-10-20: 274 targets, ~252 under 44 once opened). Since 2026-10-21
// it shows ONE of seven groups at a time, so each group is its own route: on a
// phone "Section: Microphone" opens the group list (the panel always opens on
// Microphone), then the group, then its input disclosures. "Device audio check"
// holds only read-outs. The Wake word group stops at the group (2026-10-22): its
// inputs under the default engine (sherpa) are the engine choice and the phrase
// editor, drawn without a disclosure; "Sensitivity" exists only under openwakeword,
// which a gate run cannot select without writing the server's voice config.
// Since the calm redesign (2026-10-27) Settings deep-links its sections
// (`/settings?section=voice`), and the Voice section lists the seven groups as
// buttons; each opens the panel on that group.
const VOICE_GROUP_ROUTES = [
  '/settings?section=voice+Microphone+Sound cleanup and detection',
  '/settings?section=voice+End of turn+Fine tuning',
  '/settings?section=voice+Wake word',
  '/settings?section=voice+Spoken replies',
  '/settings?section=voice+Agents',
  '/settings?section=voice+Desk PC+Timing and limits',
  '/settings?section=voice+Recordings',
];
const GATE_ROUTES = [...DEFAULT_ROUTES, '/more', '/projects', '/ide', '/design',
  '/captures', '/tasks/new', '/ralph-loops', '/workflows', '/councils', '/automations',
  '/live-assist', '/voice-diagnostics', ...VOICE_GROUP_ROUTES];
const ROUTES = flag('--routes')
  ? flag('--routes').split(',').map(s => s.trim()).filter(Boolean)
  : (GATE ? GATE_ROUTES : DEFAULT_ROUTES);

function measure(chat) {
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  // `root` is the surface measured: `main`, or the chat panel with --chat.
  let root, header = null, nav = null;
  if (chat) {
    const panes = document.querySelector('[data-testid="chat-panes"]');
    root = panes && panes.parentElement;
    if (!root) return { error: 'no chat panel ([data-testid=chat-panes]) in the DOM' };
    if (getComputedStyle(root).visibility === 'hidden') return { error: 'chat panel did not open (still visibility:hidden)' };
    // An open MODAL sheet (ChatMobileSheet: role=dialog aria-modal, opaque, inset-0)
    // makes the chat under it unreachable, so measure the sheet alone.
    const modal = Array.from(root.querySelectorAll('[aria-modal="true"]'))
      .filter(d => d.getBoundingClientRect().width > 0).pop();
    if (modal) root = modal;
  } else {
    root = document.querySelector('main');
    if (!root) return { error: 'no <main> element' };
    header = document.querySelector('main > header');
    nav = Array.from(document.querySelectorAll('div,nav'))
      .find(d => String(d.className || '').includes('fixed bottom-0'));
    // An open modal dialog (an opened surface, the `+` route form) covers the
    // page, so measure it alone -- the same rule as the chat panel's sheets.
    const modal = Array.from(document.querySelectorAll('[aria-modal="true"]'))
      .filter(d => d.getBoundingClientRect().width > 0).pop();
    if (modal) { root = modal; header = null; nav = null; }
  }

  const SEL = 'button, a[href], [role="button"], [role="tab"], [role="menuitem"], [role="switch"], [role="checkbox"], input:not([type="hidden"]), select, textarea, summary';
  const NON_TEXT_INPUT = new Set(['checkbox', 'radio', 'range', 'file', 'color', 'button', 'submit', 'reset', 'image']);

  const nameOf = el => (el.getAttribute('aria-label') || el.textContent || el.getAttribute('title')
    || el.getAttribute('placeholder') || el.getAttribute('name') || el.tagName)
    .replace(/\s+/g, ' ').trim().slice(0, 32) || el.tagName.toLowerCase();
  const hiddenUpChain = el => {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      if (getComputedStyle(n).visibility === 'hidden') return true;
    }
    return false;
  };
  // Non-whitespace text under `n` that is NOT inside a link: the prose a link sits
  // in. Text in a sibling inline element counts (`<li><strong>On this PC:</strong>
  // <a>url</a></li>` is a label and a link, a sentence), but a link's own text and
  // another link's text do not (`<li><a>A</a> <a>B</a></li>` is two targets).
  const proseText = n => Array.from(n.childNodes).some(c => c.nodeType === 3
    ? c.textContent.trim() !== ''
    : c.nodeType === 1 && c.tagName !== 'A' && proseText(c));
  // An <a> inside a sentence: its enclosing block, or an inline parent on the way
  // up to it, has prose text beside the link.
  const isInlineTextLink = el => {
    if (el.tagName !== 'A') return false;
    for (let n = el.parentElement; n && n !== root.parentElement; n = n.parentElement) {
      if (proseText(n)) return true;
      if (!getComputedStyle(n).display.startsWith('inline')) return false;
    }
    return false;
  };
  const inFcGrid = el => {
    const fc = el.closest('.fc');
    return !!fc && !el.closest('.fc-toolbar');
  };
  const hoverHidden = el => {
    let n = el;
    for (let depth = 0; depth <= 3 && n && n !== root; depth++, n = n.parentElement) {
      if (Number(getComputedStyle(n).opacity) === 0) return true;
    }
    return false;
  };

  // The part of `r` left visible by clipping ancestors. A positioned box escapes
  // the clip of ancestors below its containing block: absolute skips non-positioned
  // ones, fixed skips everything up to a transformed/filtered/contained ancestor.
  // Returns the visible part (all clipping ancestors), the part left by the
  // NON-scrolling clips only (hidden/clip -- nothing brings a box back from
  // those), and the nearest SCROLLING ancestor (auto/scroll).
  const SCROLLS = v => v === 'auto' || v === 'scroll';
  const empty = b => b.R - b.L <= 0.5 || b.B - b.T <= 0.5;
  const visibleRect = (el, r) => {
    const vis = { L: r.left, T: r.top, R: r.right, B: r.bottom };
    const hard = { ...vis };
    let scroller = null, hardBy = null;
    const own = getComputedStyle(el).position;
    let need = own === 'absolute' ? 'abs' : own === 'fixed' ? 'fixed' : null;
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      const fixedCB = cs.transform !== 'none' || cs.filter !== 'none' || /paint|layout|strict|content/.test(cs.contain);
      const isCB = need === 'fixed' ? fixedCB : need === 'abs' ? (cs.position !== 'static' || fixedCB) : true;
      if (!isCB) continue;
      need = null;
      if (a !== document.body) {
        const clipX = cs.overflowX !== 'visible', clipY = cs.overflowY !== 'visible';
        if (clipX || clipY) {
          const ar = a.getBoundingClientRect();
          const l = ar.left + a.clientLeft, t = ar.top + a.clientTop;
          const scrolls = SCROLLS(cs.overflowX) || SCROLLS(cs.overflowY);
          if (scrolls && !scroller) scroller = a;
          // A hard clip counts only BELOW the nearest scroller: one above it is
          // undone by scrolling that scroller.
          for (const box of scrolls || scroller ? [vis] : [vis, hard]) {
            if (clipX) { box.L = Math.max(box.L, l); box.R = Math.min(box.R, l + a.clientWidth); }
            if (clipY) { box.T = Math.max(box.T, t); box.B = Math.min(box.B, t + a.clientHeight); }
          }
          if (!hardBy && !(scrolls || scroller) && empty(hard)) hardBy = a;
        }
      }
      if (cs.position === 'fixed') need = 'fixed';
      else if (cs.position === 'absolute') need = 'abs';
    }
    return { vis, hardEmpty: empty(hard), hardBy, out: empty(vis), scroller };
  };
  // A control clipped away ON PURPOSE: hidden from assistive tech, inert, or under
  // a container collapsed with max-height/max-width 0 (up to the clipping one).
  const deliberatelyHidden = (el, hardBy) => {
    if (el.closest('[aria-hidden="true"], [inert]')) return true;
    for (let n = el.parentElement; n && n !== document.documentElement; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.maxHeight === '0px' || cs.maxWidth === '0px') return true;
      if (n === hardBy) break;
    }
    return false;
  };

  const targets = [];
  const clippedAway = [];
  for (const el of root.querySelectorAll(SEL)) {
    if (header && header.contains(el)) continue;
    if (nav && nav.contains(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.right <= 0 || r.left >= vw) continue;
    if (hiddenUpChain(el)) continue;
    if (isInlineTextLink(el)) continue;
    if (inFcGrid(el)) continue;
    const c = visibleRect(el, r);
    if (c.hardEmpty) {
      // Clipped to nothing by a non-scrolling ancestor: unreachable. COUNTED
      // unless hidden on purpose (header: `clipped`).
      if (!deliberatelyHidden(el, c.hardBy)) clippedAway.push({ el, w: r.width, h: r.height });
      continue;
    }
    // Page-absolute coords, so the one-snapshot geometry survives later scrolling.
    // x/y/w/h = the full box (size); vx/vy/vw/vh = its visible part (overlap,
    // spacing); `out` = scrolled out of its scroller (counted, geometry deferred).
    const v = c.out ? { L: r.left, T: r.top, R: r.right, B: r.bottom } : c.vis;
    targets.push({ el, x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height,
      vx: v.L + scrollX, vy: v.T + scrollY, vw: v.R - v.L, vh: v.B - v.T,
      out: c.out, scroller: c.scroller });
  }

  // under24 + overlaps: one snapshot, before anything scrolls.
  const n = targets.length;
  const small = targets.map(t => t.w < 24 || t.h < 24);
  const cx = t => t.vx + t.vw / 2, cy = t => t.vy + t.vh / 2;
  const circleHitsRect = (px, py, t) => {
    const dx = Math.max(t.vx - px, 0, px - (t.vx + t.vw));
    const dy = Math.max(t.vy - py, 0, py - (t.vy + t.vh));
    return dx * dx + dy * dy < 12 * 12 - 0.01;
  };
  const u24 = new Array(n).fill(false);
  const overlapPairs = [];
  const inOverlap = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = targets[i], b = targets[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      // A box scrolled out of its scroller is not where it is when tapped. Compare
      // it only with boxes that scroll WITH it (same scroller, also out); its full
      // box keeps their relative geometry, since one scroll moves both.
      if (a.out !== b.out || (a.out && a.scroller !== b.scroller)) continue;
      const ow = Math.min(a.vx + a.vw, b.vx + b.vw) - Math.max(a.vx, b.vx);
      const oh = Math.min(a.vy + a.vh, b.vy + b.vh) - Math.max(a.vy, b.vy);
      if (ow > 0.5 && oh > 0.5) {
        overlapPairs.push({ a: nameOf(a.el), b: nameOf(b.el), ow: Math.round(ow * 10) / 10, oh: Math.round(oh * 10) / 10 });
        inOverlap[i] = inOverlap[j] = true;
      }
      if (small[i] && circleHitsRect(cx(a), cy(a), b)) u24[i] = true;
      if (small[j] && circleHitsRect(cx(b), cy(b), a)) u24[j] = true;
      if (small[i] && small[j]) {
        const d = Math.hypot(cx(a) - cx(b), cy(a) - cy(b));
        if (d < 24 - 0.01) u24[i] = u24[j] = true;
      }
    }
  }

  // under44: the G5 corner probe, after scrolling each target to the centre.
  const PROBE = 44 / 2 - 1;
  const owned = new Array(n).fill(null); // true / false / null = unmeasured
  for (let i = 0; i < n; i++) {
    const el = targets[i].el;
    if (!el.isConnected) continue;
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const x0 = r.left + r.width / 2, y0 = r.top + r.height / 2;
    const pts = [[x0, y0], [x0 - PROBE, y0 - PROBE], [x0 + PROBE, y0 - PROBE],
      [x0 - PROBE, y0 + PROBE], [x0 + PROBE, y0 + PROBE]];
    let ok = true;
    for (const [x, y] of pts) {
      if (x < 0 || y < 0 || x >= vw || y >= vh) { ok = false; break; }
      const hit = document.elementFromPoint(x, y);
      if (!hit || !(hit === el || el.contains(hit))) { ok = false; break; }
    }
    owned[i] = ok;
  }
  window.scrollTo(0, 0);

  const offenders = [];
  const counts = { total: n, under44: 0, under24: 0, overlaps: overlapPairs.length, smallInputs: 0, hoverOnly: 0, unmeasured: 0, dense: 0, clipped: clippedAway.length };
  for (const { el, w, h } of clippedAway) {
    offenders.push({ name: nameOf(el), tag: el.tagName.toLowerCase(), w: Math.round(w), h: Math.round(h), flags: ['clip'] });
  }
  for (let i = 0; i < n; i++) {
    const { el, w, h } = targets[i];
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    const textEntry = tag === 'textarea' || tag === 'select' || (tag === 'input' && !NON_TEXT_INPUT.has(type));
    const fontPx = parseFloat(getComputedStyle(el).fontSize);
    const flags = [];
    if (owned[i] === null) counts.unmeasured++;
    else if (!owned[i]) {
      if (el.closest('[data-touch-dense]')) counts.dense++;
      else { counts.under44++; flags.push('u44'); }
    }
    if (u24[i]) { counts.under24++; flags.push('u24'); }
    if (inOverlap[i]) flags.push('ovl');
    if (textEntry && fontPx < 16) { counts.smallInputs++; flags.push(`font${fontPx}`); }
    if (hoverHidden(el)) { counts.hoverOnly++; flags.push('hover'); }
    if (flags.length) {
      offenders.push({ name: nameOf(el), tag: type ? `${tag}[${type}]` : tag, w: Math.round(w), h: Math.round(h), flags });
    }
  }
  const docW = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
  return { vw, ...counts, overflowX: docW - vw, offenders, overlapPairs };
}

let browser;
try {
  browser = ENGINE === 'webkit'
    ? await webkit.launch({ headless: true })
    : await chromium.launch({ channel: 'chrome', headless: true });
} catch (err) {
  console.error(`cannot launch ${ENGINE}: ${err.message.split('\n')[0]}`);
  if (ENGINE === 'webkit') console.error('install it with: npx playwright install webkit');
  process.exit(2);
}

console.log(`engine ${ENGINE}, origin ${ORIGIN}`);
const results = [];
let exceeded = 0;
try {
  for (const vp of VIEWPORTS) {
    for (const route of ROUTES) {
      const context = await browser.newContext({ ...devices[vp.device], viewport: vp.viewport, hasTouch: true });
      const page = await context.newPage();
      const label = CHAT ? `${route} (chat${CHAT_TAB !== undefined ? ` tab ${CHAT_TAB}` : ''}${CHAT_CLICK ? ` +${CHAT_CLICK}` : ''})` : route;
      const [path, ...opens] = route.split('+');
      if (CHAT || opens.length) {
        await page.route('**/api/**', r => (r.request().method() === 'GET'
          ? r.continue() : r.fulfill({ status: 204, body: '' })));
      }
      try {
        await page.goto(`${ORIGIN}${path}`, { waitUntil: 'commit', timeout: 20000 });
        await page.waitForTimeout(2600);
        // A lazy page on a loaded dev server can take longer than the fixed
        // settle; measuring before it paints counted 0 targets and passed
        // (2026-10-27). Wait for the page's own heading, up to 20s more.
        await page.waitForFunction(() => !!document.querySelector('main h1, main h2'), null, { timeout: 20000 })
          .catch(() => { /* a route without a heading is measured as it stands */ });
        await page.addStyleTag({ content: '::-webkit-scrollbar { display: none; }' });
        for (const name of opens) {
          const modal = page.locator('[aria-modal="true"]').last();
          const scope = (await modal.count()) > 0 ? modal : page;
          const btn = scope.getByRole('button', { name, exact: true }).first();
          if ((await btn.count()) === 0) throw new Error(`no button named "${name}" to open`);
          await btn.click();
          await page.waitForTimeout(1500);
        }
        if (CHAT) {
          await page.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-chat-panel')));
          await page.waitForTimeout(2600);
          if (CHAT_TAB !== undefined) {
            const panel = page.locator(':has(> [data-testid="chat-panes"])');
            const tabs = panel.locator('[role="tablist"] [role="tab"]');
            if ((await tabs.count()) > 0) {
              await tabs.nth(CHAT_TAB).click();
            } else if (CHAT_TAB > 0) {
              // Phones have no tab strip: the open chats are rows in the "Chats" sheet
              // (tab 0 is General, which the panel already shows). Row N-1 is tab N.
              await panel.getByRole('button', { name: /^Chats:/ }).first().click();
              await page.waitForTimeout(1200);
              const sheet = page.locator('[aria-modal="true"]').last();
              const skip = new Set(['New chat', 'All chats', 'Terminal', 'Files']);
              const rows = [];
              for (const btn of await sheet.getByRole('button').all()) {
                const name = ((await btn.getAttribute('aria-label')) || (await btn.innerText())).trim();
                if (!skip.has(name) && !name.startsWith('Close ')) rows.push(btn);
              }
              if (rows.length < CHAT_TAB) throw new Error(`--chat-tab ${CHAT_TAB}: only ${rows.length} open chats in the Chats sheet`);
              await rows[CHAT_TAB - 1].click();
            }
            await page.waitForTimeout(5000);
          }
          if (CHAT_CLICK !== undefined) {
            await page.locator(':has(> [data-testid="chat-panes"])').getByRole('button', { name: CHAT_CLICK, exact: true }).first().click();
            await page.waitForTimeout(1500);
          }
        }
        const m = await page.evaluate(measure, CHAT);
        if (m.error) throw new Error(m.error);
        const row = { viewport: vp.label, route: label, ...m };
        results.push(row);
        console.log(`[${vp.label}] ${label} total=${m.total} under44=${m.under44} under24=${m.under24} overlaps=${m.overlaps} smallInputs=${m.smallInputs} hoverOnly=${m.hoverOnly} overflowX=${m.overflowX} clipped=${m.clipped}${m.unmeasured ? ` unmeasured=${m.unmeasured}` : ''}${m.dense ? ` dense=${m.dense}` : ''}`);
        // Worst first: clipped away (unreachable at any size), then smallest
        // short side, then smallest area.
        const clipped = o => (o.flags.includes('clip') ? 0 : 1);
        const worst = [...m.offenders].sort((a, b) => clipped(a) - clipped(b) || Math.min(a.w, a.h) - Math.min(b.w, b.h) || a.w * a.h - b.w * b.h).slice(0, 10);
        for (const o of worst) console.log(`    ${`${o.w}x${o.h}`.padEnd(8)} ${o.tag.padEnd(16)} ${o.flags.join(',').padEnd(18)} "${o.name}"`);
        for (const [metric, max] of Object.entries(LIMITS)) {
          if (max !== undefined && m[metric] > max) {
            exceeded++;
            console.log(`    EXCEEDED ${metric}=${m[metric]} > --max ${max}`);
          }
        }
      } catch (err) {
        results.push({ viewport: vp.label, route: label, error: err.message.split('\n')[0] });
        console.log(`[${vp.label}] ${label} ERROR ${err.message.split('\n')[0]}`);
        if (Object.values(LIMITS).some(v => v !== undefined)) exceeded++;
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
}

if (JSON_OUT) {
  const out = resolve(JSON_OUT);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ engine: ENGINE, origin: ORIGIN, measuredAt: new Date().toISOString(), viewports: VIEWPORTS, results }, null, 2));
  console.log(`\nwrote ${out}`);
}

console.log('\n--- summary ---');
console.log('vp   route              total  u44  u24  ovl  smIn  hover  ovfX  clip');
for (const r of results) {
  if (r.error) { console.log(`${r.viewport.padEnd(4)} ${r.route.padEnd(18)} ERROR ${r.error}`); continue; }
  console.log(`${r.viewport.padEnd(4)} ${r.route.padEnd(18)} ${String(r.total).padStart(5)} ${String(r.under44).padStart(4)} ${String(r.under24).padStart(4)} ${String(r.overlaps).padStart(4)} ${String(r.smallInputs).padStart(5)} ${String(r.hoverOnly).padStart(6)} ${String(r.overflowX).padStart(5)} ${String(r.clipped).padStart(5)}`);
}
process.exit(exceeded > 0 ? 1 : 0);
