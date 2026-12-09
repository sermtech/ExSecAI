/**
 * Measure BLANK_SPREAD_THRESHOLD against screens that are REAL but sparse.
 *
 * The blank-frame guard refuses a capture with no picture in it. Its whole risk
 * is the other direction: refusing a screenshot somebody meant to send. This is
 * the instrument that sets the threshold, and it caught a real mistake -- the
 * guard shipped at 6 on the reasoning that "a dark editor is an order of
 * magnitude above it", and the measurements below show a dark editor with one
 * line of code scores 2.34. At 6 it would have been refused.
 *
 * Re-run this before changing the threshold. Chrome only; nothing is written.
 *
 *   node test/manual/blank-threshold-measure.mjs [threshold]
 */
import { chromium } from 'playwright';
import http from 'http';

const THRESHOLD = Number(process.argv[2] || 1);

/** Screens most likely to score LOW while still being something a person sees. */
const CASES = [
  ['empty dark editor',        'background:#1e1e1e', ''],
  ['dark editor, one line',    'background:#1e1e1e;color:#d4d4d4;font:14px monospace', '<div style="padding:20px">const x = 1;</div>'],
  ['blank white document',     'background:#ffffff', ''],
  ['white doc, one line',      'background:#ffffff;color:#111;font:14px Georgia', '<div style="padding:40px">Dear Sir,</div>'],
  ['solid mid-grey',           'background:#808080', ''],
  ['near-black wallpaper',     'background:#0a0a0c', ''],
  ['dark wallpaper + gradient','background:linear-gradient(135deg,#07070a,#141a2b)', ''],
  ['terminal, three lines',    'background:#0c0c0c;color:#cccccc;font:13px monospace', '<div style="padding:16px">$ npm test<br>ok<br>$ </div>'],
];

const srv = http.createServer((_q, r) => { r.writeHead(200, { 'Content-Type': 'text/html' }); r.end('<!doctype html><body>'); });
await new Promise((r) => srv.listen(3990, r));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto('http://127.0.0.1:3990/');

console.log(`BLANK_SPREAD_THRESHOLD = ${THRESHOLD}\n`);
let refusedReal = 0;
for (const [name, style, body] of CASES) {
  await page.setContent(`<body style="margin:0;${style};width:1280px;height:800px">${body}</body>`);
  const png = await page.screenshot();
  const spread = await page.evaluate(async (b64) => {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = 'data:image/png;base64,' + b64; });
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, c.width, c.height).data;
    const n = Math.floor(px.length / 4);
    const step = Math.max(1, Math.floor(n / 20000));
    let s = 0, s2 = 0, k = 0;
    for (let i = 0; i < n; i += step) {
      const o = i * 4;
      const l = 0.299 * px[o] + 0.587 * px[o + 1] + 0.114 * px[o + 2];
      s += l; s2 += l * l; k++;
    }
    const m = s / k;
    return Math.sqrt(Math.max(0, s2 / k - m * m));
  }, png.toString('base64'));

  const blank = spread < THRESHOLD;
  // A screen that is genuinely ONE FLAT COLOUR is indistinguishable from a
  // failed capture, and refusing it is correct. Anything with content on it is
  // not, and a refusal there is the bug this harness exists to catch.
  const hasContent = body !== '';
  if (blank && hasContent) refusedReal++;
  console.log(`  ${name.padEnd(28)} spread=${spread.toFixed(2).padStart(7)}   ` +
    `${blank ? (hasContent ? 'REFUSED A REAL SCREEN' : 'refused (flat colour -- correct)') : 'ok'}`);
}

console.log(`\n${refusedReal} screens WITH CONTENT would be refused.`);
await browser.close();
srv.close();
process.exit(refusedReal ? 1 : 0);
