/**
 * POST/GET /api/location: the phone's latest position, saved to
 * MEMORY/last-location.json for scheduled prompts. Runs against a THROWAWAY
 * data root, never the live one.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import locationRouter from '../scripts/dashboard/server/routes/system/location.js';

function setup({ enabled, geocode = async () => 'Boston City Hall' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-location-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({ location_enabled: enabled }));
  const memoryDir = path.join(root, 'MEMORY');
  const app = express();
  app.use(express.json());
  app.use('/api/location', locationRouter({ projectRoot: root, memoryDir, reverseGeocode: geocode }));
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const base = `http://127.0.0.1:${server.address().port}/api/location`;
      resolve({
        base, root, memoryDir,
        post: (body) => fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        close: () => { server.close(); fs.rmSync(root, { recursive: true, force: true }); },
      });
    });
  });
}

const GOOD = { latitude: 42.3601, longitude: -71.0589, accuracy: 25 };

test('valid reading is saved atomically with place and received_at', async () => {
  const t = await setup({ enabled: true });
  try {
    const res = await t.post(GOOD);
    assert.equal(res.status, 200);
    const saved = JSON.parse(fs.readFileSync(path.join(t.memoryDir, 'last-location.json'), 'utf8'));
    assert.deepEqual({ ...saved, received_at: undefined }, { ...GOOD, place: 'Boston City Hall', received_at: undefined });
    assert.ok(!Number.isNaN(Date.parse(saved.received_at)));
    assert.deepEqual(fs.readdirSync(t.memoryDir), ['last-location.json'], 'no temp file left behind');
  } finally { t.close(); }
});

test('geocode failure saves the fix with place null', async () => {
  const t = await setup({ enabled: true, geocode: async () => { throw new Error('offline'); } });
  try {
    assert.equal((await t.post(GOOD)).status, 200);
    const saved = JSON.parse(fs.readFileSync(path.join(t.memoryDir, 'last-location.json'), 'utf8'));
    assert.equal(saved.place, null);
  } finally { t.close(); }
});

test('bad input is 400 and nothing is written', async () => {
  const t = await setup({ enabled: true });
  try {
    const bad = [
      { ...GOOD, latitude: 91 }, { ...GOOD, latitude: -91 }, { ...GOOD, longitude: 181 },
      { ...GOOD, accuracy: -1 }, { ...GOOD, latitude: '42' }, { ...GOOD, accuracy: null },
      { latitude: 1, longitude: 1 }, {},
    ];
    for (const body of bad) assert.equal((await t.post(body)).status, 400, JSON.stringify(body));
    assert.equal(fs.existsSync(t.memoryDir), false);
  } finally { t.close(); }
});

test('location_enabled false is 403 and nothing is written', async () => {
  const t = await setup({ enabled: false });
  try {
    assert.equal((await t.post(GOOD)).status, 403);
    assert.equal(fs.existsSync(t.memoryDir), false);
  } finally { t.close(); }
});

test('GET is 404 before any save, then returns the reading with age_seconds', async () => {
  const t = await setup({ enabled: true });
  try {
    assert.equal((await fetch(t.base)).status, 404);
    await t.post(GOOD);
    const file = path.join(t.memoryDir, 'last-location.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    saved.received_at = new Date(Date.now() - 90_000).toISOString();
    fs.writeFileSync(file, JSON.stringify(saved));
    const res = await fetch(t.base);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.latitude, GOOD.latitude);
    assert.ok(body.age_seconds >= 89 && body.age_seconds <= 95, `age ${body.age_seconds}`);
  } finally { t.close(); }
});
