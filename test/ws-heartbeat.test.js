import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { attachWsKeepalive } from '../scripts/dashboard/server/lib/ws-keepalive.js';

function fakeWs() {
  const ws = new EventEmitter();
  ws.pings = 0;
  ws.terminated = false;
  ws.ping = () => { ws.pings += 1; };
  ws.terminate = () => { ws.terminated = true; ws.emit('close'); };
  return ws;
}

test('pings every interval and keeps a socket that answers', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const ws = fakeWs();
  attachWsKeepalive(ws, 30000);
  t.mock.timers.tick(30000);
  assert.equal(ws.pings, 1);
  ws.emit('pong');
  t.mock.timers.tick(30000);
  assert.equal(ws.pings, 2);
  ws.emit('pong');
  t.mock.timers.tick(30000);
  assert.equal(ws.terminated, false);
  assert.equal(ws.pings, 3);
});

test('terminates a socket that missed the previous ping', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const ws = fakeWs();
  attachWsKeepalive(ws, 30000);
  t.mock.timers.tick(30000);
  assert.equal(ws.terminated, false);
  t.mock.timers.tick(30000);
  assert.equal(ws.terminated, true);
});

test('stops pinging after close', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const ws = fakeWs();
  attachWsKeepalive(ws, 30000);
  ws.emit('close');
  t.mock.timers.tick(90000);
  assert.equal(ws.pings, 0);
});
