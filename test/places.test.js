import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildGoogleMapsUrl,
  parseGoogleMapsResults,
  googleMapsPlaces,
  formatNearbyResult,
  haversineMeters,
  buildOverpassQuery,
  parseOverpassElements,
  formatLocationBlock,
  reverseGeocode,
  nearbyPlaces,
  COARSE_ACCURACY_M,
} from '../scripts/core/places.js';

// Boston City Hall area -- the coordinates every check below is anchored on,
// and the ones the live feasibility probe used.
const LAT = 42.3601;
const LON = -71.0589;

describe('haversineMeters', () => {
  it('is zero for the same point', () => {
    assert.equal(haversineMeters(LAT, LON, LAT, LON), 0);
  });

  it('measures a known short hop', () => {
    // 0.001 degrees of latitude is ~111 m anywhere on Earth.
    const d = haversineMeters(LAT, LON, LAT + 0.001, LON);
    assert.ok(d > 105 && d < 118, `expected ~111 m, got ${d}`);
  });

  it('is symmetric', () => {
    const a = haversineMeters(LAT, LON, 42.37, -71.06);
    const b = haversineMeters(42.37, -71.06, LAT, LON);
    assert.equal(Math.round(a), Math.round(b));
  });
});

describe('buildOverpassQuery', () => {
  it('asks for the requested radius around the requested point', () => {
    const q = buildOverpassQuery(LAT, LON, { radiusM: 400, kinds: ['cafe'] });
    assert.match(q, /around:400,42\.3601,-71\.0589/);
    assert.match(q, /\[out:json\]/);
  });

  it('searches nodes AND ways, because a supermarket is a building not a point', () => {
    const q = buildOverpassQuery(LAT, LON, { radiusM: 400, kinds: ['supermarket'] });
    assert.match(q, /node\[/);
    assert.match(q, /way\[/);
    // `center` is what gives a way a coordinate to measure distance from.
    assert.match(q, /out center/);
  });

  it('ORs several kinds into one request rather than one request each', () => {
    const q = buildOverpassQuery(LAT, LON, { radiusM: 300, kinds: ['cafe', 'pharmacy'] });
    assert.match(q, /cafe/);
    assert.match(q, /pharmacy/);
  });

  it('refuses an unbounded radius', () => {
    assert.throws(() => buildOverpassQuery(LAT, LON, { radiusM: 999999, kinds: ['cafe'] }),
      /radius/i);
  });

  it('refuses a query with no kinds -- that would return the whole map', () => {
    assert.throws(() => buildOverpassQuery(LAT, LON, { radiusM: 300, kinds: [] }), /kind/i);
  });
});

describe('parseOverpassElements', () => {
  const elements = [
    { type: 'node', lat: LAT + 0.0009, lon: LON, tags: { amenity: 'cafe', name: 'Far Cafe' } },
    { type: 'node', lat: LAT + 0.0001, lon: LON, tags: { amenity: 'cafe', name: 'Near Cafe', 'addr:street': 'Salem Street' } },
    { type: 'node', lat: LAT, lon: LON, tags: { amenity: 'cafe' } },   // unnamed
    { type: 'way', center: { lat: LAT + 0.0004, lon: LON }, tags: { shop: 'supermarket', name: 'Mid Market' } },
  ];

  it('returns the nearest first', () => {
    const out = parseOverpassElements(elements, LAT, LON);
    assert.deepEqual(out.map((p) => p.name), ['Near Cafe', 'Mid Market', 'Far Cafe']);
  });

  // An unnamed node is a map artefact, not a place a person can be sent to.
  it('drops unnamed features', () => {
    const out = parseOverpassElements(elements, LAT, LON);
    assert.equal(out.some((p) => !p.name), false);
  });

  it('reads a way through its center, so buildings are not dropped', () => {
    const out = parseOverpassElements(elements, LAT, LON);
    const market = out.find((p) => p.name === 'Mid Market');
    assert.ok(market, 'the way should survive');
    assert.ok(market.distanceM > 0 && market.distanceM < 100, `got ${market.distanceM}`);
  });

  it('carries the kind and the street when OSM has them', () => {
    const out = parseOverpassElements(elements, LAT, LON);
    const near = out.find((p) => p.name === 'Near Cafe');
    assert.equal(near.kind, 'cafe');
    assert.equal(near.street, 'Salem Street');
  });

  it('caps the list', () => {
    const out = parseOverpassElements(elements, LAT, LON, { limit: 2 });
    assert.equal(out.length, 2);
  });

  it('survives a feature with no coordinates at all', () => {
    const out = parseOverpassElements([{ type: 'way', tags: { name: 'Ghost' } }], LAT, LON);
    assert.deepEqual(out, []);
  });
});

describe('formatLocationBlock', () => {
  // THE non-negotiable. A desktop fix can be tens of kilometres wide and looks
  // exactly like a GPS fix on the wire; if the agent cannot see the radius it
  // will name a street it has no basis for.
  it('always states the accuracy', () => {
    const block = formatLocationBlock({ lat: LAT, lon: LON, accuracyM: 12 });
    assert.match(block, /12 m/);
  });

  it('warns, in words, when the fix is too coarse to name a street', () => {
    const block = formatLocationBlock({ lat: LAT, lon: LON, accuracyM: 28000 });
    assert.match(block, /28 km/);
    assert.match(block, /do not/i);
  });

  it('does not warn on a fix that is actually precise', () => {
    const block = formatLocationBlock({ lat: LAT, lon: LON, accuracyM: 8 });
    assert.doesNotMatch(block, /do not/i);
  });

  it('uses the same threshold it exports', () => {
    assert.doesNotMatch(formatLocationBlock({ lat: LAT, lon: LON, accuracyM: COARSE_ACCURACY_M - 1 }), /do not/i);
    assert.match(formatLocationBlock({ lat: LAT, lon: LON, accuracyM: COARSE_ACCURACY_M + 1 }), /do not/i);
  });

  it('includes the place name when one was resolved', () => {
    const block = formatLocationBlock({ lat: LAT, lon: LON, accuracyM: 10, placeName: 'Cambridge Street, Boston' });
    assert.match(block, /Cambridge Street, Boston/);
  });

  it('still produces a usable block when reverse geocoding failed', () => {
    const block = formatLocationBlock({ lat: LAT, lon: LON, accuracyM: 10, placeName: null });
    assert.match(block, /42\.3601/);
    assert.match(block, /10 m/);
  });

  it('is fenced like the other injected blocks so the model can tell it from the user', () => {
    const block = formatLocationBlock({ lat: LAT, lon: LON, accuracyM: 10 });
    assert.match(block, /\[Location\]/);
    assert.match(block, /---/);
  });

  it('refuses coordinates that are not on Earth', () => {
    assert.throws(() => formatLocationBlock({ lat: 91, lon: 0, accuracyM: 1 }), /latitude/i);
    assert.throws(() => formatLocationBlock({ lat: 0, lon: 181, accuracyM: 1 }), /longitude/i);
  });
});

describe('reverseGeocode', () => {
  it('returns the display name Nominatim gave', async () => {
    const fetchImpl = async () => ({
      ok: true,
      json: async () => ({ display_name: 'Main Plaza, Cambridge Street, Boston' }),
    });
    assert.equal(await reverseGeocode(LAT, LON, { fetchImpl }), 'Main Plaza, Cambridge Street, Boston');
  });

  // Nominatim's usage policy REQUIRES an identifying User-Agent; the default
  // one is blocked, which shows up as a silent empty answer.
  it('identifies itself', async () => {
    let seen = null;
    const fetchImpl = async (_url, init) => {
      seen = init?.headers?.['User-Agent'];
      return { ok: true, json: async () => ({ display_name: 'x' }) };
    };
    await reverseGeocode(LAT, LON, { fetchImpl });
    assert.ok(seen && seen.length > 0, 'a User-Agent must be sent');
  });

  // Found by running the real thing: a 28 km fix reverse-geocoded to a specific
  // plaza. Warning the model afterwards does not help when the line above the
  // warning already invented a street, so a coarse fix is resolved coarsely.
  it('asks for a street-level name only when the fix is street-level', async () => {
    const zooms = [];
    const fetchImpl = async (url) => {
      zooms.push(Number(new URL(url).searchParams.get('zoom')));
      return { ok: true, json: async () => ({ display_name: 'x' }) };
    };
    await reverseGeocode(LAT, LON, { fetchImpl, accuracyM: 12 });
    await reverseGeocode(LAT, LON, { fetchImpl, accuracyM: 5000 });
    await reverseGeocode(LAT, LON, { fetchImpl, accuracyM: 28000 });

    assert.equal(zooms[0], 18, 'a GPS fix may be named to the building');
    assert.ok(zooms[1] < 18, 'a 5 km fix must not be named to a building');
    assert.ok(zooms[2] < zooms[1], 'a 28 km fix must be coarser still');
  });

  it('defaults to street level when accuracy is unknown', async () => {
    let zoom = null;
    const fetchImpl = async (url) => {
      zoom = Number(new URL(url).searchParams.get('zoom'));
      return { ok: true, json: async () => ({ display_name: 'x' }) };
    };
    await reverseGeocode(LAT, LON, { fetchImpl });
    assert.equal(zoom, 18);
  });

  // A missing street name must not cost the user their whole turn: the
  // coordinates alone are still useful, and the block says so.
  it('returns null rather than throwing when the lookup fails', async () => {
    const fetchImpl = async () => { throw new Error('offline'); };
    assert.equal(await reverseGeocode(LAT, LON, { fetchImpl }), null);
  });

  it('returns null on a non-ok response', async () => {
    const fetchImpl = async () => ({ ok: false, status: 429, json: async () => ({}) });
    assert.equal(await reverseGeocode(LAT, LON, { fetchImpl }), null);
  });
});

describe('nearbyPlaces', () => {
  it('parses what Overpass returned', async () => {
    const fetchImpl = async () => ({
      ok: true,
      json: async () => ({
        elements: [{ type: 'node', lat: LAT, lon: LON, tags: { amenity: 'cafe', name: 'Peet’s' } }],
      }),
    });
    const out = await nearbyPlaces(LAT, LON, { kinds: ['cafe'], fetchImpl, scrapeImpl: deadBridge });
    assert.equal(out.source, 'osm');
    assert.equal(out.places.length, 1);
    assert.equal(out.places[0].name, 'Peet’s');
  });

  // Overpass rejects a bare body; the query must be form-encoded as `data=`.
  it('posts the query form-encoded', async () => {
    let body = null;
    const fetchImpl = async (_url, init) => {
      body = init?.body;
      return { ok: true, json: async () => ({ elements: [] }) };
    };
    await nearbyPlaces(LAT, LON, { kinds: ['cafe'], fetchImpl, scrapeImpl: deadBridge });
    assert.match(String(body), /^data=/);
  });

  // Hit for real while testing this feature. A bare "429" makes the agent report
  // an empty neighbourhood, which is a lie the user cannot detect. The message must
  // also NEVER tell the model to wait and retry: it obeyed once and looped for
  // 29.5 minutes while Overpass was down.
  it('says a rate limit is a rate limit, and tells the model not to retry', async () => {
    const fetchImpl = async () => ({ ok: false, status: 429, json: async () => ({}) });
    await assert.rejects(
      () => nearbyPlaces(LAT, LON, { kinds: ['cafe'], fetchImpl, scrapeImpl: deadBridge }),
      (err) => /rate-limiting this machine/i.test(err.message)
        && /Do not retry/.test(err.message)
        && !/wait a minute/i.test(err.message),
    );
  });

  it('calls a 504 overloaded, not rate limiting', async () => {
    const fetchImpl = async () => ({ ok: false, status: 504, json: async () => ({}) });
    await assert.rejects(
      () => nearbyPlaces(LAT, LON, { kinds: ['cafe'], fetchImpl, scrapeImpl: deadBridge }),
      (err) => /overloaded \(504\)/.test(err.message)
        && !/rate-limiting/i.test(err.message)
        && !/wait a minute/i.test(err.message),
    );
  });

  it('fails LOUD when Overpass is unreachable', async () => {
    const fetchImpl = async () => { throw new Error('ETIMEDOUT'); };
    await assert.rejects(
      () => nearbyPlaces(LAT, LON, { kinds: ['cafe'], fetchImpl, scrapeImpl: deadBridge }),
      /ETIMEDOUT|Overpass/,
    );
  });

  it('treats an empty OpenStreetMap answer as nothing found, not an error', async () => {
    const fetchImpl = async () => ({ ok: true, json: async () => ({ elements: [] }) });
    const out = await nearbyPlaces(LAT, LON, { kinds: ['cafe'], fetchImpl, scrapeImpl: deadBridge });
    assert.equal(out.source, 'osm');
    assert.deepEqual(out.places, []);
  });

  it('answers from Google Maps first and never touches Overpass when that works', async () => {
    let overpassCalls = 0;
    const fetchImpl = async () => { overpassCalls += 1; return { ok: true, json: async () => ({ elements: [] }) }; };
    const scrapeImpl = async () => ({ ok: true, html: fixture('pharmacy') });
    const out = await nearbyPlaces(G_LAT, G_LON, { kinds: ['pharmacy'], fetchImpl, scrapeImpl });
    assert.equal(out.source, 'google');
    assert.ok(out.places.length > 0);
    assert.equal(overpassCalls, 0);
  });

  it('sends the free-text query to Google, defaulting to the kinds as words', async () => {
    const urls = [];
    const scrapeImpl = async (url) => { urls.push(url); return { ok: true, html: fixture('coffee') }; };
    await nearbyPlaces(G_LAT, G_LON, { kinds: ['fast_food', 'cafe'], scrapeImpl });
    await nearbyPlaces(G_LAT, G_LON, { kinds: ['toilets'], query: 'public restroom', scrapeImpl });
    assert.match(urls[0], /\/maps\/search\/fast\+food\+or\+cafe\//);
    assert.match(urls[1], /\/maps\/search\/public\+restroom\//);
  });

  it('falls back to OpenStreetMap when the bridge is unreachable, and says why', async () => {
    const fetchImpl = async () => ({
      ok: true,
      json: async () => ({ elements: [{ type: 'node', lat: LAT, lon: LON, tags: { amenity: 'cafe', name: 'Peet\u2019s' } }] }),
    });
    const out = await nearbyPlaces(LAT, LON, { kinds: ['cafe'], fetchImpl, scrapeImpl: deadBridge });
    assert.equal(out.source, 'osm');
    assert.match(out.googleError, /bridge down/);
    assert.equal(out.places[0].name, 'Peet\u2019s');
  });

  it('falls back when the bridge answers ok:false', async () => {
    const fetchImpl = async () => ({ ok: true, json: async () => ({ elements: [] }) });
    const scrapeImpl = async () => ({ ok: false, error: 'tab crashed' });
    const out = await nearbyPlaces(LAT, LON, { kinds: ['cafe'], fetchImpl, scrapeImpl });
    assert.equal(out.source, 'osm');
    assert.match(out.googleError, /tab crashed/);
  });

  it('throws ONE error naming both reasons when both sources fail', async () => {
    const fetchImpl = async () => ({ ok: false, status: 504, json: async () => ({}) });
    await assert.rejects(
      () => nearbyPlaces(LAT, LON, { kinds: ['cafe'], fetchImpl, scrapeImpl: deadBridge }),
      (err) => /bridge down/.test(err.message)
        && /overloaded \(504\)/.test(err.message)
        && /Do not retry, wait, or write your own map queries\.$/.test(err.message)
        && !/wait a minute/i.test(err.message),
    );
  });

  it('refuses a bad kind before spending a bridge call', async () => {
    let called = false;
    const scrapeImpl = async () => { called = true; return { ok: true, html: '' }; };
    await assert.rejects(() => nearbyPlaces(LAT, LON, { kinds: ['nope'], scrapeImpl }), /Unknown kind/);
    assert.equal(called, false);
  });
});

// The real cleaned pages the headed bridge returned, saved verbatim. Searched
// from G_LAT/G_LON. Nothing here is invented HTML: the structure under test is
// the structure Google actually served.
const G_LAT = 40.2079;
const G_LON = -74.0037;
const fixture = (name) => readFileSync(
  new URL(`./fixtures/places/google-maps-${name}.html`, import.meta.url), 'utf8');
const deadBridge = async () => { throw new Error('bridge down'); };

describe('buildGoogleMapsUrl', () => {
  it('puts the query and the point in the path, spaces as plus', () => {
    assert.equal(
      buildGoogleMapsUrl(G_LAT, G_LON, 'public restroom'),
      'https://www.google.com/maps/search/public+restroom/@40.2079,-74.0037,15z?hl=en',
    );
  });

  it('escapes characters that would break the path', () => {
    assert.match(buildGoogleMapsUrl(G_LAT, G_LON, 'a&b/c'), /\/search\/a%26b%2Fc\//);
  });

  it('refuses coordinates that are not on Earth', () => {
    assert.throws(() => buildGoogleMapsUrl(91, 0, 'x'), /latitude/i);
  });
});

describe('parseGoogleMapsResults (real fixtures)', () => {
  const parse = (name, opts) => parseGoogleMapsResults(fixture(name), G_LAT, G_LON, opts);

  for (const name of ['coffee', 'restroom', 'pharmacy']) {
    it(`reads ${name}: named, with coordinates, nearest first`, () => {
      const out = parse(name, { limit: 50 });
      assert.ok(out.length > 0, 'expected results');
      for (const p of out) {
        assert.ok(p.name && p.name.length > 0);
        assert.ok(Number.isFinite(p.lat) && Number.isFinite(p.lon));
        assert.ok(Number.isInteger(p.distanceM));
        assert.equal(typeof p.sponsored, 'boolean');
      }
      const d = out.map((p) => p.distanceM);
      assert.deepEqual(d, [...d].sort((a, b) => a - b));
    });

    it(`keeps ${name} details free of snippets, icon glyphs and button labels`, () => {
      for (const p of parse(name, { limit: 50 })) {
        assert.doesNotMatch(p.details, /["\u201c\u201d]/, `quote in: ${p.details}`);
        assert.doesNotMatch(p.details, /[\ue000-\uf8ff]/, `glyph in: ${p.details}`);
        assert.doesNotMatch(p.details, /Directions|Visit Site|Sponsored|No reviews|Back to top/);
        assert.doesNotMatch(p.details, /[\u202f\u00a0]|\s{2}/, `whitespace in: ${p.details}`);
        assert.ok(!p.details.split(' \u00b7 ').includes(p.name), 'details repeat the name');
        assert.ok(!p.details.split(' \u00b7 ').some((x) => x === '' || x === '\u00b7'));
      }
    });
  }

  it('marks the CVS ad in the pharmacy fixture as sponsored, with its address and phone', () => {
    const out = parse('pharmacy', { limit: 50 });
    const cvs = out.find((p) => /CVS/.test(p.name));
    assert.ok(cvs, 'CVS should be present');
    assert.equal(cvs.sponsored, true);
    assert.match(cvs.details, /178 Washington Street/);
    assert.match(cvs.details, /\(212\) 843-0731/);
    assert.equal(cvs.rating, 4.3);
    assert.equal(cvs.reviews, 22);
  });

  it('finds the known restroom address and leaves rating off a no-reviews place', () => {
    const out = parse('restroom', { limit: 50 });
    assert.ok(out.some((p) => p.details.includes('550 Grossman Dr')));
    const bare = out.find((p) => p.name === 'Bathroom' && p.rating === undefined);
    assert.ok(bare, 'a Bathroom marked No reviews should have no rating');
    assert.equal(bare.rating, undefined);
    assert.equal(bare.reviews, undefined);
    assert.match(bare.details, /Public bathroom/);
  });

  it('carries an Open or Closed status, with hours, for coffee', () => {
    const out = parse('coffee', { limit: 50 });
    assert.ok(out.some((p) => /\b(Open|Closed)\b/.test(p.details)));
    const cape = out.find((p) => p.name === 'Cape Cod Coffee');
    assert.match(cape.details, /Open \u00b7 Closes 8 PM/);
    assert.equal(cape.rating, 4.4);
  });

  it('caps the list and defaults to a sane limit', () => {
    assert.equal(parse('pharmacy', { limit: 2 }).length, 2);
    assert.ok(parse('pharmacy').length <= 12);
  });

  it('returns nothing for the page that had not finished loading', () => {
    assert.deepEqual(parse('still-loading'), []);
  });

  it('skips an article with no coordinates and dedupes identical name+coords', () => {
    const a = (name, c) => `<div role="article"><a aria-label="${name}" href="https://www.google.com/maps/place/x/data=${c}?hl=en&amp;x=1"><span>${name}</span></a></div>`;
    const html = a('Dup &amp; Co', '!3d40.2080!4d-74.0037') + a('Dup &amp; Co', '!3d40.2080!4d-74.0037') + a('No Coords', '!1s0x1');
    const out = parseGoogleMapsResults(html, G_LAT, G_LON);
    assert.equal(out.length, 1);
    assert.equal(out[0].name, 'Dup & Co');
  });
});

describe('googleMapsPlaces', () => {
  it('returns parsed places and asks the bridge for the built url', async () => {
    let seen = null;
    const scrapeImpl = async (url) => { seen = url; return { ok: true, html: fixture('restroom') }; };
    const out = await googleMapsPlaces(G_LAT, G_LON, 'public restroom', { scrapeImpl });
    assert.equal(seen, buildGoogleMapsUrl(G_LAT, G_LON, 'public restroom'));
    assert.ok(out.length > 0);
  });

  it('throws on the page that had not loaded -- it is not "nothing nearby"', async () => {
    const scrapeImpl = async () => ({ ok: true, html: fixture('still-loading') });
    await assert.rejects(
      () => googleMapsPlaces(G_LAT, G_LON, 'coffee', { scrapeImpl }),
      /Google Maps returned no readable results/,
    );
  });

  it('throws with the bridge error when ok is false', async () => {
    const scrapeImpl = async () => ({ ok: false, error: 'navigation timeout' });
    await assert.rejects(() => googleMapsPlaces(G_LAT, G_LON, 'coffee', { scrapeImpl }), /navigation timeout/);
  });

  it('throws when the bridge sets an error even with ok true', async () => {
    const scrapeImpl = async () => ({ ok: true, html: fixture('coffee'), error: 'partial' });
    await assert.rejects(() => googleMapsPlaces(G_LAT, G_LON, 'coffee', { scrapeImpl }), /partial/);
  });

  it('throws a readable reason when the bridge cannot be reached', async () => {
    await assert.rejects(() => googleMapsPlaces(G_LAT, G_LON, 'coffee', { scrapeImpl: deadBridge }), /bridge down/);
  });
});

describe('formatNearbyResult', () => {
  it('words a Google answer with distance, details, rating and an ad marker', () => {
    const text = formatNearbyResult({
      source: 'google',
      places: [
        { name: 'CVS Pharmacy', distanceM: 950, details: 'Pharmacy \u00b7 178 Washington Street', rating: 4.3, reviews: 22, sponsored: true },
        { name: 'Bathroom', distanceM: 1200, details: 'Public bathroom', sponsored: false },
      ],
    });
    assert.equal(text, [
      '2 found via Google Maps, nearest first:',
      '- CVS Pharmacy -- 950 m \u00b7 Pharmacy \u00b7 178 Washington Street \u00b7 4.3 stars (22) [ad]',
      '- Bathroom -- 1200 m \u00b7 Public bathroom',
    ].join('\n'));
  });

  it('names the fallback and why Google was unavailable, keeping the OSM line shape', () => {
    const text = formatNearbyResult({
      source: 'osm',
      googleError: 'bridge down',
      places: [{ name: 'Near Cafe', kind: 'cafe', street: 'Salem Street', distanceM: 40 }],
    });
    assert.equal(text, [
      '1 found via OpenStreetMap (Google Maps unavailable: bridge down), nearest first:',
      '- Near Cafe (cafe) -- 40 m, Salem Street',
    ].join('\n'));
  });
});
