/**
 * Read-only companion to mobile-layout-gate.mjs for the two UNGATED metrics.
 * Prints WHICH controls are under 44x44 and WHICH text nodes are clipped,
 * classifying the clipped ones as ellipsis (intentional truncation, the full
 * string is still offered via title/hover) vs hard-cut (information is simply
 * gone mid-word).
 *
 * Usage: node test/manual/mobile-ergonomics-diag.mjs /schedule /prompts
 */
import { chromium, devices } from 'playwright';

const routes = process.argv.slice(2).filter(a => a.startsWith('/'));
if (!routes.length) { console.error('give at least one /route'); process.exit(1); }

function collect() {
  const path = (el) => {
    const parts = [];
    let n = el;
    for (let i = 0; n && i < 4; i++, n = n.parentElement) {
      parts.unshift(n.tagName.toLowerCase() + '.' + String(n.className || '').split(/\s+/).slice(0, 4).join('.'));
    }
    return parts.join(' > ');
  };
  const small = [];
  for (const el of document.querySelectorAll('button,a,[role="button"],input,select')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.top > window.innerHeight || r.bottom < 0) continue;
    if (r.height >= 40 && r.width >= 40) continue;
    small.push({
      w: Math.round(r.width), h: Math.round(r.height),
      tag: el.tagName.toLowerCase(),
      text: (el.textContent || '').trim().slice(0, 24),
      cls: String(el.className || '').slice(0, 90),
      path: path(el.parentElement || el),
    });
  }
  const clipped = [];
  for (const el of document.querySelectorAll('h1,h2,h3,h4,p,span,div,td,th,label,button')) {
    if (el.children.length > 0) continue;
    if (!(el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0)) continue;
    const cs = getComputedStyle(el);
    clipped.push({
      lost: el.scrollWidth - el.clientWidth,
      // line-clamp draws its own ellipsis at the clamp point but leaves
      // text-overflow at 'clip', so it is intentional truncation too.
      ellipsis: cs.textOverflow === 'ellipsis' || (cs.webkitLineClamp && cs.webkitLineClamp !== 'none'),
      title: el.hasAttribute('title'),
      tag: el.tagName.toLowerCase(),
      text: (el.textContent || '').trim().slice(0, 30),
      cls: String(el.className || '').slice(0, 80),
      path: path(el.parentElement || el),
    });
  }
  return { small, clipped };
}

const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
for (const route of routes) {
  const ctx = await browser.newContext({ ...devices['iPhone 13'], hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:3001${route}`, { waitUntil: 'commit', timeout: 20000 });
  await page.waitForTimeout(2600);
  const { small, clipped } = await page.evaluate(collect);
  console.log(`\n===== ${route} =====`);
  const bySig = new Map();
  for (const s of small) {
    const sig = `${s.w}x${s.h} ${s.tag} [${s.cls}]`;
    bySig.set(sig, (bySig.get(sig) || { n: 0, ex: s }));
    bySig.get(sig).n++;
  }
  console.log(`-- small targets (${small.length}) --`);
  for (const [sig, v] of [...bySig.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 18)) {
    console.log(`  x${String(v.n).padStart(3)}  ${sig}`);
    console.log(`        text="${v.ex.text}"  in ${v.ex.path}`);
  }
  const hard = clipped.filter(c => !c.ellipsis);
  console.log(`-- clipped text (${clipped.length}: ${clipped.length - hard.length} ellipsis, ${hard.length} hard-cut) --`);
  const hSig = new Map();
  for (const c of hard) {
    const sig = `${c.tag} [${c.cls}]`;
    hSig.set(sig, (hSig.get(sig) || { n: 0, ex: c }));
    hSig.get(sig).n++;
  }
  for (const [sig, v] of [...hSig.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 14)) {
    console.log(`  x${String(v.n).padStart(3)}  lost ${v.ex.lost}px  ${sig}`);
    console.log(`        text="${v.ex.text}"  in ${v.ex.path}`);
  }
  const ellSig = new Map();
  for (const c of clipped.filter(x => x.ellipsis)) {
    const sig = `${c.tag} [${c.cls}]`;
    ellSig.set(sig, (ellSig.get(sig) || { n: 0, ex: c }));
    ellSig.get(sig).n++;
  }
  console.log('  -- ellipsis (intentional) top --');
  for (const [sig, v] of [...ellSig.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 8)) {
    console.log(`  x${String(v.n).padStart(3)}  title=${v.ex.title}  ${sig}`);
  }
  await ctx.close();
}
await browser.close();
