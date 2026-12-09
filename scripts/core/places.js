/**
 * Where the user is, and what is around them.
 *
 * Two free, key-less services, chosen after measuring the alternative: a web
 * search for "coffee shops near 42.3601,-71.0589" through this repo's own
 * smart-crawler returned a neighbourhood guide, the Google Maps HOMEPAGE and an
 * antipode page -- ten results, zero coffee shops. A search engine is not a
 * places index, and no amount of GPS accuracy fixes that. Overpass returns real
 * named businesses from raw coordinates, and Nominatim turns coordinates into a
 * street, both without an account.
 *
 * The split of responsibilities here is deliberate:
 *
 *   - REVERSE GEOCODING IS BEST-EFFORT. A missing street name costs a little
 *     context; it must never cost the user their turn, so it returns null on
 *     failure. This is a stated exception to the repo's fail-fast rule and the
 *     only one in this file.
 *   - A PLACES SEARCH FAILS LOUD. The agent asked a question it cannot answer
 *     without an answer, and a silent empty list reads as "there is nothing
 *     near you", which is a lie with consequences.
 */

/** Above this, a fix is a network guess rather than GPS, and the block says so
 *  in words. 1 km is roughly where "which street" stops being answerable. */
export const COARSE_ACCURACY_M = 1000;

/** Overpass will happily scan a country. Nothing here needs more than a walk. */
const MAX_RADIUS_M = 5000;
const DEFAULT_RADIUS_M = 800;
const DEFAULT_LIMIT = 12;

/** Nominatim's usage policy REQUIRES an identifying agent; the default one is
 *  blocked, and the block shows up as an empty answer rather than an error. */
const USER_AGENT = 'ExSecAI-dashboard (personal assistant, self-hosted)';

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/reverse';
const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';

const REQUEST_TIMEOUT_MS = 15000;

/** The smart-crawler headed bridge: the user's REAL Chrome, which Google Maps
 *  serves normally. A server-side fetch of Maps gets a consent wall or a shell. */
const SCRAPE_URL = 'http://127.0.0.1:9999/headed/scrape';
/** The bridge waits up to 20 s for results to render; leave room on top. */
const SCRAPE_WAIT_MS = 20000;
const SCRAPE_TIMEOUT_MS = 45000;
/** Without this selector one measured call returned a still-loading page (1180
 *  bytes, zero results); with it the call took 2.6-3.7 s. */
const SCRAPE_WAIT_SELECTOR = '[role=feed] [role=article]';

/**
 * OSM tags worth searching, keyed by the plain word a person would say. The
 * value is the raw `key=value` an Overpass filter needs.
 */
const KIND_TAGS = {
  cafe: 'amenity=cafe',
  restaurant: 'amenity=restaurant',
  bar: 'amenity=bar',
  fast_food: 'amenity=fast_food',
  pharmacy: 'amenity=pharmacy',
  hospital: 'amenity=hospital',
  doctor: 'amenity=doctors',
  bank: 'amenity=bank',
  atm: 'amenity=atm',
  fuel: 'amenity=fuel',
  parking: 'amenity=parking',
  toilets: 'amenity=toilets',
  post_office: 'amenity=post_office',
  library: 'amenity=library',
  school: 'amenity=school',
  place_of_worship: 'amenity=place_of_worship',
  supermarket: 'shop=supermarket',
  convenience: 'shop=convenience',
  bakery: 'shop=bakery',
  hardware: 'shop=hardware',
  clothes: 'shop=clothes',
  hairdresser: 'shop=hairdresser',
  laundry: 'shop=laundry',
  hotel: 'tourism=hotel',
  museum: 'tourism=museum',
  attraction: 'tourism=attraction',
  park: 'leisure=park',
  gym: 'leisure=fitness_centre',
  bus_stop: 'highway=bus_stop',
  station: 'railway=station',
};

/** The words a caller may pass, for a tool description and for validation. */
export const PLACE_KINDS = Object.keys(KIND_TAGS);

const EARTH_RADIUS_M = 6371008.8;

/** Great-circle distance in metres. Used to sort and to report how far. */
export function haversineMeters(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a));
}

function assertOnEarth(lat, lon) {
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new Error(`Invalid latitude: ${lat}`);
  }
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
    throw new Error(`Invalid longitude: ${lon}`);
  }
}

/**
 * The Overpass QL for "these kinds, within this radius, around this point".
 *
 * Both `node` and `way` are searched: a cafe is usually a point but a
 * supermarket is a building, and querying nodes alone silently loses every
 * place big enough to have a footprint. `out center` is what gives a way a
 * single coordinate to measure from.
 * @param {number} lat
 * @param {number} lon
 * @param {{ radiusM?: number, kinds?: string[] }} [opts]
 */
export function buildOverpassQuery(lat, lon, { radiusM = DEFAULT_RADIUS_M, kinds } = {}) {
  assertOnEarth(lat, lon);
  if (!Array.isArray(kinds) || kinds.length === 0) {
    throw new Error('At least one kind is required; an unfiltered query returns the whole map');
  }
  if (!Number.isFinite(radiusM) || radiusM <= 0 || radiusM > MAX_RADIUS_M) {
    throw new Error(`radius must be between 1 and ${MAX_RADIUS_M} metres, got ${radiusM}`);
  }
  const unknown = kinds.filter((k) => !KIND_TAGS[k]);
  if (unknown.length) {
    throw new Error(`Unknown kind(s): ${unknown.join(', ')}. Known: ${PLACE_KINDS.join(', ')}`);
  }

  const around = `(around:${radiusM},${lat},${lon})`;
  const clauses = kinds.flatMap((k) => {
    const [key, value] = KIND_TAGS[k].split('=');
    const filter = `["${key}"="${value}"]`;
    return [`  node${filter}${around};`, `  way${filter}${around};`];
  });
  return `[out:json][timeout:25];\n(\n${clauses.join('\n')}\n);\nout center ${DEFAULT_LIMIT * 4};`;
}

/** The single coordinate of an element: a node has its own, a way has a center. */
function elementPoint(el) {
  if (Number.isFinite(el?.lat) && Number.isFinite(el?.lon)) return { lat: el.lat, lon: el.lon };
  if (Number.isFinite(el?.center?.lat) && Number.isFinite(el?.center?.lon)) return el.center;
  return null;
}

/** The plain word for what an element is, from whichever tag carries it. */
function elementKind(tags) {
  return tags.amenity || tags.shop || tags.tourism || tags.leisure
    || tags.highway || tags.railway || null;
}

/**
 * Overpass elements -> a list a person could act on: named, nearest first.
 *
 * UNNAMED FEATURES ARE DROPPED. OSM is full of untagged nodes, and "there is an
 * unnamed cafe 40 m away" is not an answer anyone can use.
 */
export function parseOverpassElements(elements, lat, lon, { limit = DEFAULT_LIMIT } = {}) {
  if (!Array.isArray(elements)) return [];
  return elements
    .map((el) => {
      const tags = el?.tags || {};
      const point = elementPoint(el);
      if (!tags.name || !point) return null;
      return {
        name: tags.name,
        kind: elementKind(tags),
        street: tags['addr:street'] || null,
        distanceM: Math.round(haversineMeters(lat, lon, point.lat, point.lon)),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.distanceM - b.distanceM)
    .slice(0, limit);
}

/** Metres, said the way a person would say them. */
function describeDistance(m) {
  if (m < 1000) return `${m} m`;
  // "28 km", not "28.0 km" -- a spoken answer reads the decimal aloud.
  const km = (m / 1000).toFixed(1).replace(/\.0$/, '');
  return `${km} km`;
}

/**
 * The block appended to a turn when location sharing is on.
 *
 * The accuracy radius is NOT optional, and that is the whole point of this
 * function. A phone reports metres; a desktop with no GPS reports a network
 * guess that can be tens of kilometres wide and looks identical on the wire.
 * Without the radius in front of it a model will confidently name a street it
 * has no basis for, and above COARSE_ACCURACY_M it is told so in words rather
 * than left to infer it from a number.
 */
export function formatLocationBlock({ lat, lon, accuracyM, placeName = null }) {
  assertOnEarth(lat, lon);
  const accuracy = Number.isFinite(accuracyM) ? describeDistance(Math.round(accuracyM)) : 'unknown';
  const lines = [
    '',
    '',
    '---',
    '[Location]',
    `Coordinates: ${lat}, ${lon} (accurate to within ${accuracy})`,
  ];
  if (placeName) lines.push(`Place: ${placeName}`);
  if (Number.isFinite(accuracyM) && accuracyM > COARSE_ACCURACY_M) {
    lines.push(
      'This is a coarse network fix, not GPS. Do not state a street address or claim'
      + ' to know exactly where the user is; say roughly which area it is, and ask if'
      + ' precision matters.',
    );
  }
  lines.push('---', '');
  return lines.join('\n');
}

/** fetch with a deadline, so a hung service cannot hold a turn open forever. */
async function fetchWithTimeout(fetchImpl, url, init = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * How precisely to name a point, given how precisely we know it.
 *
 * Found by running the real thing: a 28 km network fix was reverse-geocoded to
 * "Main Plaza, Cambridge Street, Government Center" -- a specific plaza we have
 * no basis for. Warning the model afterwards is not enough when the sentence
 * above the warning is already inventing a street. So a coarse fix is resolved
 * at a coarse zoom and comes back as a city, which is the true answer.
 *
 * Nominatim zooms: 18 = building, 14 = suburb, 10 = city.
 */
function zoomForAccuracy(accuracyM) {
  if (!Number.isFinite(accuracyM)) return 18;
  if (accuracyM > COARSE_ACCURACY_M * 10) return 10;   // >10 km: city at best
  if (accuracyM > COARSE_ACCURACY_M) return 14;        // >1 km: neighbourhood
  return 18;
}

/**
 * Coordinates -> a human place name, or null.
 *
 * BEST EFFORT ON PURPOSE (see the file header): every failure path returns null
 * so the turn still carries usable coordinates.
 */
export async function reverseGeocode(lat, lon, { fetchImpl = fetch, accuracyM = null } = {}) {
  assertOnEarth(lat, lon);
  const url = `${NOMINATIM_URL}?format=json&lat=${lat}&lon=${lon}&zoom=${zoomForAccuracy(accuracyM)}`;
  try {
    const res = await fetchWithTimeout(fetchImpl, url, {
      headers: { 'User-Agent': USER_AGENT },
    });
    if (!res?.ok) {
      console.warn(`[places] reverse geocode returned ${res?.status}`);
      return null;
    }
    const body = await res.json();
    return body?.display_name || null;
  } catch (err) {
    console.warn(`[places] reverse geocode failed: ${err.message}`);
    return null;
  }
}

/** The Google Maps search page for a free-text query centred on a point. */
export function buildGoogleMapsUrl(lat, lon, query) {
  assertOnEarth(lat, lon);
  if (typeof query !== 'string' || !query.trim()) throw new Error('A search query is required');
  const q = encodeURIComponent(query.trim()).replace(/%20/g, '+');
  return `https://www.google.com/maps/search/${q}/@${lat},${lon},15z?hl=en`;
}

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return NAMED_ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Whitespace in the cleaned page includes U+202F and U+00A0 (inside "8 PM"). */
function squash(text) {
  return text.replace(/[\s\u202f\u00a0]+/g, ' ').trim();
}

/** Leaf-span texts that are not a place's facts: buttons, ad labels, and the page's
 *  own "Back to top" link that trails the last result. */
const NOISE_TEXT = new Set(['Sponsored', 'Directions', 'Visit Site', 'No reviews', 'Back to top', '\u00b7']);

/**
 * The useful leaf-span texts of one result, in page order.
 *
 * Review snippets are the hard part: Google splits one quote across several
 * spans ("... was amazing and " / "coffee" / "." with the quote marks on the
 * first and last), so the middle fragment has no quote mark of its own. Quote
 * marks therefore toggle a "inside a snippet" state and everything while it is
 * on is dropped.
 */
function articleFacts(block, name) {
  const facts = [];
  let inQuote = false;
  for (const m of block.matchAll(/<span[^>]*>([^<]*)<\/span>/g)) {
    // Icon glyphs are private-use characters; they carry no words.
    let text = squash(decodeEntities(m[1]).replace(/[\ue000-\uf8ff]/g, ''));
    const quotes = (text.match(/["\u201c\u201d]/g) || []).length;
    if (quotes % 2 === 1) { inQuote = !inQuote; continue; }
    if (quotes > 0 || inQuote) continue;
    // "Closes 9 PM" (with a leading middle dot) is the tail of "Open"; the join supplies the separator.
    text = text.replace(/^\u00b7\s*/, '');
    if (!text || text === name || NOISE_TEXT.has(text)) continue;
    facts.push(text);
  }
  return facts;
}

/**
 * Google Maps result page (cleaned HTML) -> places, nearest first.
 *
 * One `role="article"` per result. The anchor's aria-label is the name and its
 * href carries the coordinates as `!3d<lat>!4d<lon>`; an article without them
 * cannot be placed, so it is skipped.
 */
export function parseGoogleMapsResults(html, lat, lon, { limit = DEFAULT_LIMIT } = {}) {
  if (typeof html !== 'string') return [];
  const seen = new Set();
  const places = [];
  for (const block of html.split('role="article"').slice(1)) {
    const anchor = block.match(/<a aria-label="([^"]*)" href="([^"]*)"/);
    if (!anchor) continue;
    const name = squash(decodeEntities(anchor[1]));
    const coords = decodeEntities(anchor[2]).match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
    if (!name || !coords) continue;
    const pLat = Number(coords[1]);
    const pLon = Number(coords[2]);
    const key = `${name}|${pLat}|${pLon}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const place = {
      name,
      lat: pLat,
      lon: pLon,
      distanceM: Math.round(haversineMeters(lat, lon, pLat, pLon)),
      sponsored: /<span>Sponsored<\/span>/.test(block),
      details: articleFacts(block, name).join(' \u00b7 '),
    };
    const rating = block.match(/aria-label="(\d+(?:\.\d+)?) stars? ([\d,]+) Reviews?"/);
    if (rating) {
      place.rating = Number(rating[1]);
      place.reviews = Number(rating[2].replace(/,/g, ''));
    }
    places.push(place);
  }
  return places
    .sort((a, b) => a.distanceM - b.distanceM)
    .slice(0, limit);
}

/** One POST to the headed bridge; resolves to its JSON body, throws on transport. */
async function bridgeScrape(url, fetchImpl = fetch) {
  let res;
  try {
    res = await fetchWithTimeout(fetchImpl, SCRAPE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, wait_ms: SCRAPE_WAIT_MS, wait_selector: SCRAPE_WAIT_SELECTOR }),
    }, SCRAPE_TIMEOUT_MS);
  } catch (err) {
    throw new Error(`the browser bridge is not reachable (${err.message})`);
  }
  if (!res?.ok) throw new Error(`the browser bridge returned HTTP ${res?.status}`);
  return res.json();
}

/**
 * Places from Google Maps, read through the user's own Chrome. THROWS with a
 * short human reason on every failure, including a page with zero results: a
 * page that did not finish loading looks exactly like an empty search, and
 * "nothing nearby" must never be how a broken read sounds.
 */
export async function googleMapsPlaces(lat, lon, query, { scrapeImpl = bridgeScrape, limit = DEFAULT_LIMIT } = {}) {
  const url = buildGoogleMapsUrl(lat, lon, query);
  const body = await scrapeImpl(url);
  if (!body?.ok || body.error) {
    throw new Error(`the browser bridge failed: ${body?.error || 'unknown error'}`);
  }
  const places = parseGoogleMapsResults(body.html, lat, lon, { limit });
  if (places.length === 0) throw new Error('Google Maps returned no readable results');
  return places;
}

/** Overpass half of the lookup. Throws a short reason; never advises retrying. */
async function overpassPlaces(lat, lon, { kinds, radiusM, limit, fetchImpl }) {
  const query = buildOverpassQuery(lat, lon, { radiusM, kinds });
  let res;
  try {
    res = await fetchWithTimeout(fetchImpl, OVERPASS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT,
      },
      // Overpass rejects a bare body; the query rides as a `data` field.
      body: `data=${encodeURIComponent(query)}`,
    });
  } catch (err) {
    throw new Error(`Overpass request failed: ${err.message}`);
  }
  // Say what the status MEANS: "Overpass returned 429" tells the agent nothing
  // it can act on, and it will otherwise report the area as empty. These are
  // reasons, not instructions -- an earlier wording said "wait a minute and try
  // again" and the model looped on it for 29.5 minutes. The only instruction
  // lives in nearbyPlaces, once, when every source has failed.
  if (res?.status === 429) throw new Error('OpenStreetMap is rate-limiting this machine');
  if (res?.status === 504) throw new Error('OpenStreetMap is overloaded (504)');
  if (!res?.ok) throw new Error(`Overpass returned ${res?.status}`);
  const body = await res.json();
  return parseOverpassElements(body?.elements, lat, lon, { limit });
}

/**
 * What is around a point: Google Maps first (via the user's Chrome), then
 * OpenStreetMap. Returns `{ source: 'google', places }` or
 * `{ source: 'osm', places, googleError }`. THROWS when both fail -- an empty
 * list must mean "nothing of that kind is nearby", never "the lookup broke".
 * @param {number} lat
 * @param {number} lon
 * @param {{ kinds?: string[], query?: string, radiusM?: number, limit?: number,
 *   fetchImpl?: typeof fetch, scrapeImpl?: (url: string) => Promise<any> }} [opts]
 * @returns {Promise<{ source: string, places: any[], googleError?: string }>}
 */
export async function nearbyPlaces(lat, lon, {
  kinds, query, radiusM = DEFAULT_RADIUS_M, limit = DEFAULT_LIMIT, fetchImpl = fetch, scrapeImpl,
} = {}) {
  // Validate for BOTH sources up front. Otherwise a bad kind or radius would be
  // swallowed as a "Google failed" and only surface after a wasted bridge call.
  buildOverpassQuery(lat, lon, { radiusM, kinds });

  const text = (typeof query === 'string' && query.trim())
    || kinds.map((k) => k.replace(/_/g, ' ')).join(' or ');
  let googleError;
  try {
    const places = await googleMapsPlaces(lat, lon, text, { scrapeImpl, limit });
    return { source: 'google', places };
  } catch (err) {
    googleError = err.message;
  }

  try {
    const places = await overpassPlaces(lat, lon, { kinds, radiusM, limit, fetchImpl });
    return { source: 'osm', places, googleError };
  } catch (err) {
    throw new Error(
      `Google Maps: ${googleError}. OpenStreetMap: ${err.message}. `
      + 'Tell the user the places search is unavailable right now. '
      + 'Do not retry, wait, or write your own map queries.',
    );
  }
}

/**
 * A nearbyPlaces result as the text the agent reads.
 * @param {{ source: string, places: any[], googleError?: string }} result
 */
export function formatNearbyResult({ source, places, googleError }) {
  if (source === 'google') {
    const lines = places.map((p) => {
      const rating = Number.isFinite(p.rating) ? `${p.rating} stars (${p.reviews})` : '';
      const parts = [`${p.distanceM} m`, p.details, rating].filter(Boolean);
      return `- ${p.name} -- ${parts.join(' \u00b7 ')}${p.sponsored ? ' [ad]' : ''}`;
    });
    return `${places.length} found via Google Maps, nearest first:\n${lines.join('\n')}`;
  }
  const lines = places.map((p) =>
    `- ${p.name} (${p.kind || 'place'}) -- ${p.distanceM} m${p.street ? `, ${p.street}` : ''}`);
  return `${places.length} found via OpenStreetMap (Google Maps unavailable: ${googleError}), nearest first:\n${lines.join('\n')}`;
}
