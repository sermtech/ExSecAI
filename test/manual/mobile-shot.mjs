import { chromium, devices } from 'playwright';
const routes = process.argv.slice(2).filter(a => a.startsWith('/'));
const tagArg = process.argv.indexOf('--tag');
const tag = tagArg > -1 ? process.argv[tagArg + 1] : 'shot';
const browser = await chromium.launch({ channel: 'chrome', headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
for (const route of routes) {
  const ctx = await browser.newContext({ ...devices['iPhone 13'], hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:3001${route}`, { waitUntil: 'commit', timeout: 20000 });
  await page.waitForTimeout(2600);
  const name = route === '/' ? 'home' : route.replace(/\//g, '_').slice(1);
  await page.screenshot({ path: `TMP/mobile-${tag}-${name}.png`, fullPage: false });
  console.log(`TMP/mobile-${tag}-${name}.png`);
  await ctx.close();
}
await browser.close();
