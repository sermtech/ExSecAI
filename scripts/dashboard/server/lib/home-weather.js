/**
 * Home "Today" weather: Open-Meteo (no key; free tier 10,000 calls/day, this
 * makes ~48) for the configured place. Spec docs/plans/2026-10-28-home-today.md
 * (D5, AC10). Pure except fetchWeather, whose fetch is injectable.
 */

const WMO = new Map([
  [0, 'Clear'], [1, 'Mostly clear'], [2, 'Partly cloudy'], [3, 'Overcast'],
  [45, 'Fog'], [48, 'Fog'],
  [51, 'Light drizzle'], [53, 'Drizzle'], [55, 'Heavy drizzle'], [56, 'Freezing drizzle'], [57, 'Freezing drizzle'],
  [61, 'Light rain'], [63, 'Rain'], [65, 'Heavy rain'], [66, 'Freezing rain'], [67, 'Freezing rain'],
  [71, 'Light snow'], [73, 'Snow'], [75, 'Heavy snow'], [77, 'Snow grains'],
  [80, 'Showers'], [81, 'Showers'], [82, 'Heavy showers'], [85, 'Snow showers'], [86, 'Snow showers'],
  [95, 'Thunderstorm'], [96, 'Thunderstorm, hail'], [99, 'Thunderstorm, hail'],
]);

/** WMO weather code in words; an unmapped code says so rather than guessing. */
export function weatherText(code) {
  return WMO.get(code) ?? `Code ${code}`;
}

export function weatherUrl(lat, lon, units) {
  const q = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    current: 'temperature_2m,weather_code',
    hourly: 'temperature_2m,weather_code,precipitation_probability',
    daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    temperature_unit: units === 'C' ? 'celsius' : 'fahrenheit',
    timezone: 'auto',
    forecast_days: '2',
  });
  return `https://api.open-meteo.com/v1/forecast?${q}`;
}

const ROAD = /\b(street|st|road|rd|avenue|ave|lane|ln|drive|dr|way|boulevard|blvd|highway|hwy|route|court|ct|place|pl|parkway|pkwy)\b/i;

/** The town from a Nominatim display name ("100, Main Street, Springfield, ..." -> "Springfield"). */
export function shortPlace(displayName) {
  if (!displayName) return null;
  const parts = displayName.split(',').map((p) => p.trim()).filter((p) => p && !/^\d+$/.test(p));
  if (!parts.length) return null;
  return ROAD.test(parts[0]) && parts[1] ? parts[1] : parts[0];
}

/**
 * Where to forecast: a fixed place, or the phone's last reported location.
 * null = no location known (the card says so).
 * @param {{mode: string, lat: number|null, lon: number|null, label: string|null}} w
 * @param {{latitude: number, longitude: number, place?: string|null} | null} lastLocation
 */
export function resolveWeatherLocation(w, lastLocation) {
  if (w.mode === 'fixed') return { lat: w.lat, lon: w.lon, place: w.label || `${w.lat}, ${w.lon}` };
  if (!lastLocation) return null;
  return {
    lat: lastLocation.latitude,
    lon: lastLocation.longitude,
    place: w.label || shortPlace(lastLocation.place) || 'Your location',
  };
}

/** Shape an Open-Meteo answer into the card's data (HomeWeatherData). */
export function shapeWeather(body, { lat, lon, place, units }) {
  const c = body?.current;
  const h = body?.hourly;
  const d = body?.daily;
  if (!c || typeof c.temperature_2m !== 'number' || !h?.time || !d?.time) {
    throw new Error('Open-Meteo answer is missing current, hourly or daily data');
  }
  const hours = [];
  for (let i = 0; i < h.time.length && hours.length < 4; i++) {
    const t = h.time[i];
    if (t > c.time && Number(t.slice(11, 13)) % 3 === 0) {
      hours.push({ time: t, temp: Math.round(h.temperature_2m[i]), code: h.weather_code[i], precip: h.precipitation_probability[i] ?? 0 });
    }
  }
  return {
    place,
    lat,
    lon,
    units,
    current: { temp: Math.round(c.temperature_2m), code: c.weather_code, text: weatherText(c.weather_code) },
    today: {
      high: Math.round(d.temperature_2m_max[0]),
      low: Math.round(d.temperature_2m_min[0]),
      precipMax: d.precipitation_probability_max[0] ?? 0,
    },
    hours,
    link: `https://weather.com/weather/today/l/${lat},${lon}`,
  };
}

export async function fetchWeather(loc, units, fetchImpl = fetch) {
  const res = await fetchImpl(weatherUrl(loc.lat, loc.lon, units), { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Open-Meteo answered ${res.status}`);
  return shapeWeather(await res.json(), { ...loc, units });
}
