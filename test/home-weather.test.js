/**
 * Home "Today" weather (lib/home-weather.js): the Open-Meteo request, the
 * shaped answer, the short place name, and the no-location state. No network:
 * fetch is injected. Spec docs/plans/2026-10-28-home-today.md (AC10).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  weatherUrl, shapeWeather, shortPlace, resolveWeatherLocation, fetchWeather, weatherText,
} from '../scripts/dashboard/server/lib/home-weather.js';

// Captured shape of a real Open-Meteo answer (2026-10-28, Boston), trimmed.
const hours = Array.from({ length: 48 }, (_, i) => `2026-10-${28 + Math.floor(i / 24)}T${String(i % 24).padStart(2, '0')}:00`);
const ANSWER = {
  current: { time: '2026-10-28T08:15', temperature_2m: 48.4, weather_code: 2 },
  hourly: {
    time: hours,
    temperature_2m: hours.map((_, i) => 40 + i),
    weather_code: hours.map((_, i) => (i === 18 ? 61 : 2)),
    precipitation_probability: hours.map((_, i) => (i === 18 ? 70 : 5)),
  },
  daily: { time: ['2026-10-28', '2026-10-29'], temperature_2m_max: [58.2, 61], temperature_2m_min: [39.4, 41], precipitation_probability_max: [70, 10] },
};

test('url: the fields the card needs, local timezone, the chosen units', () => {
  const u = new URL(weatherUrl(38.55, -97.27, 'F'));
  assert.equal(u.origin + u.pathname, 'https://api.open-meteo.com/v1/forecast');
  assert.equal(u.searchParams.get('latitude'), '38.55');
  assert.equal(u.searchParams.get('temperature_unit'), 'fahrenheit');
  assert.equal(u.searchParams.get('timezone'), 'auto');
  assert.equal(new URL(weatherUrl(1, 2, 'C')).searchParams.get('temperature_unit'), 'celsius');
});

test('shape: now, today high/low, and the next four 3-hour slots after now', () => {
  const d = shapeWeather(ANSWER, { lat: 38.55, lon: -97.27, place: 'Lakeside', units: 'F' });
  assert.deepEqual(d.current, { temp: 48, code: 2, text: 'Partly cloudy' });
  assert.deepEqual(d.today, { high: 58, low: 39, precipMax: 70 });
  assert.deepEqual(d.hours.map((h) => h.time.slice(11, 13)), ['09', '12', '15', '18']);
  assert.deepEqual(d.hours[3], { time: '2026-10-28T18:00', temp: 58, code: 61, precip: 70 });
  assert.equal(d.place, 'Lakeside');
  assert.match(d.link, /^https:\/\//);
});

test('shape: a malformed answer is an error, not a card of zeros', () => {
  assert.throws(() => shapeWeather({ current: {} }, { lat: 1, lon: 2, place: 'x', units: 'F' }), /Open-Meteo answer is missing/);
});

test('weather text covers the codes and names an unknown one honestly', () => {
  assert.equal(weatherText(0), 'Clear');
  assert.equal(weatherText(95), 'Thunderstorm');
  assert.equal(weatherText(42), 'Code 42');
});

test('short place: the town from a Nominatim display name', () => {
  assert.equal(shortPlace('100, Main Street, Springfield, Hampden County, Massachusetts, 01101, United States'), 'Springfield');
  assert.equal(shortPlace('Lakeside, Middlesex County, Massachusetts, United States'), 'Lakeside');
  assert.equal(shortPlace(null), null);
});

test('location: fixed wins; last uses the phone; none is said plainly', () => {
  const fixed = { mode: 'fixed', lat: 38.55, lon: -97.27, label: 'Lakeside', units: 'F' };
  assert.deepEqual(resolveWeatherLocation(fixed, null), { lat: 38.55, lon: -97.27, place: 'Lakeside' });
  const phone = { latitude: 38.10, longitude: -97.59, place: '100, Main Street, Springfield, Hampden County, Massachusetts' };
  assert.deepEqual(resolveWeatherLocation({ ...fixed, mode: 'last', label: null }, phone), { lat: 38.10, lon: -97.59, place: 'Springfield' });
  assert.deepEqual(resolveWeatherLocation({ ...fixed, mode: 'last', label: 'Home' }, phone).place, 'Home', 'a label overrides the town');
  assert.equal(resolveWeatherLocation({ ...fixed, mode: 'last' }, null), null);
});

test('fetch: a non-200 answer is an error naming the status', async () => {
  const fetchImpl = async () => ({ ok: false, status: 429, json: async () => ({}) });
  await assert.rejects(fetchWeather({ lat: 1, lon: 2, place: 'x' }, 'F', fetchImpl), /Open-Meteo answered 429/);
  const good = async () => ({ ok: true, status: 200, json: async () => ANSWER });
  const d = await fetchWeather({ lat: 1, lon: 2, place: 'x' }, 'F', good);
  assert.equal(d.current.temp, 48);
});
