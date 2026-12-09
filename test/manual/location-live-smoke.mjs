/**
 * LIVE check that a shared position actually reaches the agent, and that the
 * setting gates it.
 *
 * The unit tests cover the pieces; this covers the seam no unit test can see --
 * the client sends a READING (the server has no GPS), the server reverse-geocodes
 * it, appends a [Location] block, and refuses to when sharing is off.
 *
 * It also drives the real places lookup, because "what is around me" is the
 * whole feature and a mocked fetch proves nothing about OpenStreetMap.
 *
 * NOTE: the public Overpass instance rate-limits by IP, and running this several
 * times in a row will trip it. That aborts the run with the rate-limit message
 * rather than a false failure -- wait a minute and re-run. The message itself is
 * the product code doing its job (see the 429 branch in places.js): the agent
 * must never turn a rate limit into "there is nothing near you".
 *
 * Runs against a THROWAWAY data root; never D:\ExSecAI-Data.
 *
 *   node test/manual/location-live-smoke.mjs
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { formatLocationBlock, reverseGeocode, nearbyPlaces } from '../../scripts/core/places.js';
import { createSharedAgentTools } from '../../scripts/supervisor/shared-agent-tools.js';
import { validateSettings } from '../../scripts/dashboard/server/routes/system/settings.js';
import { DEFAULT_SETTINGS } from '../../scripts/core/default-settings.js';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
void CODE_ROOT;

// Boston City Hall. A real place with real businesses around it.
const LAT = 42.3601;
const LON = -71.0589;

let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-loc-'));
fs.mkdirSync(path.join(dataRoot, 'CONFIG'), { recursive: true });

try {
  console.log('the setting exists and is guarded:');
  check('location_enabled defaults to OFF',
    DEFAULT_SETTINGS.location_enabled === false, String(DEFAULT_SETTINGS.location_enabled));
  check('a non-boolean is rejected',
    typeof validateSettings({ location_enabled: 'yes' }) === 'string');
  check('a boolean is accepted',
    validateSettings({ location_enabled: true }) === null);

  console.log('\nreverse geocoding is honest about precision:');
  const precise = await reverseGeocode(LAT, LON, { accuracyM: 14 });
  const coarse = await reverseGeocode(LAT, LON, { accuracyM: 28000 });
  check('a GPS fix resolves to a street', !!precise && precise.length > 20, String(precise));
  check('a 28 km fix does NOT invent a street',
    !!coarse && coarse.length < String(precise).length,
    `coarse=${coarse}`);

  console.log('\nthe block the agent receives:');
  const phoneBlock = formatLocationBlock({ lat: LAT, lon: LON, accuracyM: 14, placeName: precise });
  check('names the place', phoneBlock.includes('Boston'));
  check('states the accuracy', /within 14 m/.test(phoneBlock));
  check('does not warn on a good fix', !/do not/i.test(phoneBlock));

  const desktopBlock = formatLocationBlock({ lat: LAT, lon: LON, accuracyM: 28000, placeName: coarse });
  check('warns in words on a coarse fix', /do not/i.test(desktopBlock));
  check('states the coarse radius', /within 28 km/.test(desktopBlock));

  console.log('\nthe agent tool answers "what is around me":');
  const tools = createSharedAgentTools(dataRoot, { env: 'chat' });
  const tool = tools.find((t) => t.name === 'nearby_places');
  check('nearby_places is registered for chat sessions', !!tool);

  const res = await tool.execute('smoke', {
    latitude: LAT, longitude: LON, kinds: ['cafe', 'pharmacy'], radius_m: 500,
  });
  const text = res.content[0].text;
  const named = (text.match(/^- /gm) || []).length;
  check('returns real named places', named >= 3, `${named} found`);
  check('each carries a distance', /\d+ m/.test(text));
  console.log(text.split('\n').slice(0, 5).map((l) => '        ' + l).join('\n'));

  console.log('\nfailure modes are loud, not silent:');
  const bad = await tool.execute('smoke', {
    latitude: LAT, longitude: LON, kinds: ['not_a_real_kind'],
  });
  check('an unknown kind is refused with a reason',
    /failed:/.test(bad.content[0].text), bad.content[0].text.slice(0, 80));

  // Google is skipped on purpose: this check is about the OpenStreetMap empty answer.
  const noBridge = async () => { throw new Error('skipped'); };
  const empty = await nearbyPlaces(0.0, 0.0, { kinds: ['cafe'], radiusM: 200, scrapeImpl: noBridge });
  check('genuinely empty ocean returns an empty list, not an error',
    Array.isArray(empty.places) && empty.places.length === 0, `${empty.places.length} found`);

  console.log(`\n${failed === 0 ? 'ALL CHECKS PASSED' : `${failed} CHECK(S) FAILED`}`);
} catch (err) {
  console.error('\nsmoke aborted:', err.message);
  failed++;
} finally {
  fs.rmSync(dataRoot, { recursive: true, force: true });
}

process.exit(failed === 0 ? 0 : 1);
