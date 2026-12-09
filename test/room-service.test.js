/**
 * lib/room-service.js -- rooms of real agents. The model runner is a fake that records every
 * prompt, so each test can say who was asked, in what order, and what each one saw.
 * Councils are untouched (test/council-engine.test.js, council-service.test.js).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRoomService } from '../scripts/dashboard/server/lib/room-service.js';
import { runBackendTurn } from '../scripts/dashboard/server/lib/council/council-engine.js';
import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import { readRoom } from '../scripts/core/room-store.js';

const SLUGS = ['money', 'ministry', 'writer', 'chief'];
const NL = String.fromCharCode(10);

function env({ reply, loadRole } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'room-svc-'));
  const agentsDir = path.join(root, 'AGENTS');
  const roomsDir = path.join(root, 'ROOMS');
  const memoryDir = path.join(root, 'MEMORY');
  for (const s of SLUGS) {
    fs.mkdirSync(path.join(agentsDir, s), { recursive: true });
    fs.writeFileSync(path.join(agentsDir, s, 'agent.md'), `---\ndescription: ${s}\ncolor: #112233\n---\n# Agent: ${s}\n`);
  }
  const turns = [];
  const ledger = [];
  const daily = [];
  const runTurn = async (slug, prompt) => {
    turns.push({ slug, prompt });
    const r = reply ? await reply(slug, prompt, turns.length) : { content: `answer ${turns.length} from ${slug}` };
    return { errored: null, usage: { input: 10, output: 5, cost: { total: 0.01 } }, ...r };
  };
  const svc = createRoomService({
    roomsDir, agentsDir, memoryDir,
    deps: {
      runTurn,
      loadRole: loadRole ?? ((_dir, slug) => ({ body: `ROLE of ${slug}`, memory: `MEMORY of ${slug}`, skills: { own: [], shared: [] } })),
      statsLog: (stats, name, dir, status) => ledger.push({ stats, name, dir, status }),
      updateDailyCost: async (usd, dir) => { daily.push({ usd, dir }); },
      now: () => new Date(2026, 10, 18, 9, 0, 0),
    },
  });
  return { root, agentsDir, roomsDir, memoryDir, svc, turns, ledger, daily };
}

const open = (e, extra = {}) => e.svc.create({ title: 'Budget', owner: 'money', participants: ['money', 'ministry', 'writer'], ...extra });

test('create: every agent must be a pack; an agent owner is seated as a participant', async () => {
  const e = env();
  await assert.rejects(e.svc.create({ title: 'X', owner: 'money', participants: ['ghost'] }), (err) => err.status === 400 && /No such agent: ghost/.test(err.message));
  const room = await e.svc.create({ title: 'Plan', owner: 'chief', participants: ['writer'] });
  assert.deepEqual(room.participants, ['writer', 'chief']);
});

test('create: a private agent (private: true) cannot be seated, as participant or owner -- its memory would reach a shared transcript', async () => {
  const e = env();
  fs.mkdirSync(path.join(e.agentsDir, 'family-care'), { recursive: true });
  fs.writeFileSync(path.join(e.agentsDir, 'family-care', 'agent.md'), '---' + NL + 'description: f' + NL + 'private: true' + NL + 'color: #112233' + NL + '---' + NL + '# Agent: Family Care' + NL);
  await assert.rejects(e.svc.create({ title: 'X', owner: 'owner', participants: ['family-care', 'money'] }), (err) => err.status === 400 && /private/.test(err.message) && /family-care/.test(err.message));
  await assert.rejects(e.svc.create({ title: 'Y', owner: 'family-care', participants: ['money'] }), (err) => err.status === 400 && /private/.test(err.message));
  assert.deepEqual(fs.existsSync(e.roomsDir) ? fs.readdirSync(e.roomsDir) : [], [], 'nothing created');
});

test('read: the display name comes from the agent.md "# Agent:" heading', async () => {
  const e = env();
  const room = await e.svc.create({ title: 'Names', owner: 'owner', participants: ['money'] });
  const full = await e.svc.read(room.slug);
  assert.equal(full.agents.money.name, 'money');
});

test('normal mode: only the @mentioned agents reply, in mention order', async () => {
  const e = env();
  const { slug } = await open(e);
  const { mentions, done } = await e.svc.post(slug, { text: 'Hi @writer and @money, thoughts?' });
  await done;
  assert.deepEqual(mentions, ['writer', 'money']);
  assert.deepEqual(e.turns.map((t) => t.slug), ['writer', 'money']);
  const room = await readRoom(e.roomsDir, slug);
  assert.deepEqual(room.messages.map((m) => m.from), ['owner', 'writer', 'money']);
});

test('normal mode: a post with no mention starts no turn and costs nothing', async () => {
  const e = env();
  const { slug } = await open(e);
  const { done, mentions } = await e.svc.post(slug, { text: 'just a note' });
  await done;
  assert.deepEqual(mentions, []);
  assert.equal(e.turns.length, 0);
  assert.equal(e.ledger.length, 0);
});

test('each mentioned agent sees the replies before it, and its own role and memory', async () => {
  const e = env();
  const { slug } = await open(e);
  const { done } = await e.svc.post(slug, { text: '@writer then @money' });
  await done;
  const [first, second] = e.turns;
  assert.match(first.prompt, /ROLE of writer/);
  assert.match(first.prompt, /MEMORY of writer/);
  assert.doesNotMatch(first.prompt, /ROLE of money/);
  assert.doesNotMatch(first.prompt, /answer 1 from writer/);
  assert.match(second.prompt, /ROLE of money/);
  assert.match(second.prompt, /answer 1 from writer/, 'the second agent sees the first reply');
  assert.match(second.prompt, /Owner: @writer then @money/);
});

test('an unknown mention refuses the post: nothing is written, nobody is asked', async () => {
  const e = env();
  const { slug } = await open(e);
  await assert.rejects(e.svc.post(slug, { text: 'ask @chief' }), (err) => err.status === 400 && /@chief is not in this room/.test(err.message));
  assert.equal((await readRoom(e.roomsDir, slug)).messages.length, 0);
  assert.equal(e.turns.length, 0);
});

test('an agent that posts a mention does not ask itself', async () => {
  const e = env();
  const { slug } = await open(e);
  const { mentions, done } = await e.svc.post(slug, { from: 'money', text: '@money and @ministry please' });
  await done;
  assert.deepEqual(mentions, ['ministry']);
  assert.deepEqual(e.turns.map((t) => t.slug), ['ministry']);
});

test('every agent turn books its usage in the cost ledger under room:<slug>', async () => {
  const e = env();
  const { slug } = await open(e);
  const { done } = await e.svc.post(slug, { text: '@writer @money' });
  await done;
  assert.equal(e.ledger.length, 2);
  assert.deepEqual(e.ledger[0], { stats: { tokens: { input: 10, output: 5 }, cost: 0.01 }, name: `room:${slug}`, dir: e.memoryDir, status: 'completed' });
  assert.deepEqual(e.daily.map((d) => d.usd), [0.01, 0.01]);
});

test('a failed turn is written into the room as a system note and the next agent still answers', async () => {
  const e = env({ reply: (slug) => (slug === 'writer' ? { content: '', errored: 'rate limit' } : { content: 'ok' }) });
  const { slug } = await open(e);
  const { done } = await e.svc.post(slug, { text: '@writer @money' });
  await done;
  const room = await readRoom(e.roomsDir, slug);
  assert.deepEqual(room.messages.map((m) => [m.from, m.text]), [
    ['owner', '@writer @money'], ['system', '@writer could not answer: rate limit'], ['money', 'ok'],
  ]);
  assert.equal(e.ledger[0].status, 'failed');
});

test('two posts in a row never interleave: the second chain waits for the first', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const e = env({ reply: async (slug, _p, n) => { if (n === 1) await gate; return { content: `r${n}` }; } });
  const { slug } = await open(e);
  const a = await e.svc.post(slug, { text: '@writer' });
  const b = await e.svc.post(slug, { text: '@money' });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(e.turns.map((t) => t.slug), ['writer'], 'money waits for writer to finish');
  release();
  await Promise.all([a.done, b.done]);
  assert.deepEqual(e.turns.map((t) => t.slug), ['writer', 'money']);
});

test('deliberate mode: a post only adds to the transcript, even with a mention', async () => {
  const e = env();
  const { slug } = await open(e, { mode: 'deliberate' });
  const { done, mentions } = await e.svc.post(slug, { text: 'Should we cut @money?' });
  await done;
  assert.deepEqual(mentions, []);
  assert.equal(e.turns.length, 0);
});

test('deliberate: every participant answers once, in seat order, then the room owner writes the verdict to outcome.md', async () => {
  const e = env({ reply: (slug, prompt) => ({ content: prompt.includes('write the verdict') ? '## The call\nKeep it.' : `view of ${slug}` }) });
  const { slug } = await open(e, { mode: 'deliberate' });
  await (await e.svc.post(slug, { text: 'Cut the budget?' })).done;
  const { done } = await e.svc.deliberate(slug);
  await done;
  assert.deepEqual(e.turns.map((t) => t.slug), ['money', 'ministry', 'writer', 'money'], 'seats once each, then the owner');
  assert.match(e.turns[1].prompt, /view of money/, 'a later seat sees the earlier answers');
  assert.match(e.turns[3].prompt, /view of writer/, 'the verdict sees every answer');
  const room = await readRoom(e.roomsDir, slug);
  assert.equal(room.status, 'closed');
  assert.equal(room.outcome, '## The call\nKeep it.\n');
  assert.deepEqual(room.messages.filter((m) => m.from !== 'owner').map((m) => m.from), ['money', 'ministry', 'writer']);
});

test('deliberate: a room owned by the human (owner) stays open with a note and writes no outcome', async () => {
  const e = env();
  const { slug } = await open(e, { mode: 'deliberate', owner: 'owner' });
  const { done } = await e.svc.deliberate(slug);
  await done;
  assert.deepEqual(e.turns.map((t) => t.slug), ['money', 'ministry', 'writer']);
  const room = await readRoom(e.roomsDir, slug);
  assert.equal(room.status, 'open');
  assert.equal(room.outcome, null);
  assert.match(room.messages.at(-1).text, /The verdict is yours/);
  assert.equal(room.messages.at(-1).from, 'system');
});

test('deliberate: a normal-mode room refuses (409) and nobody is asked', async () => {
  const e = env();
  const { slug } = await open(e);
  await assert.rejects(e.svc.deliberate(slug), (err) => err.status === 409);
  assert.equal(e.turns.length, 0);
});

test('deliberate: an owner turn that fails leaves the room open with a note, not closed on nothing', async () => {
  const e = env({ reply: (slug, _p, n) => (n === 4 ? { content: '', errored: 'boom' } : { content: 'v' }) });
  const { slug } = await open(e, { mode: 'deliberate' });
  await (await e.svc.deliberate(slug)).done;
  const room = await readRoom(e.roomsDir, slug);
  assert.equal(room.status, 'open');
  assert.match(room.messages.map((m) => m.text).join('\n'), /stays open/);
});

test('close (normal): the room owner agent writes outcome.md from the transcript', async () => {
  const e = env({ reply: () => ({ content: '## The call\nDone.' }) });
  const { slug } = await open(e);
  await (await e.svc.post(slug, { text: 'We agreed on the plan.' })).done;
  const { done } = await e.svc.close(slug);
  await done;
  assert.deepEqual(e.turns.map((t) => t.slug), ['money']);
  assert.match(e.turns[0].prompt, /We agreed on the plan\./);
  assert.match(e.turns[0].prompt, /write the conclusion/);
  const room = await readRoom(e.roomsDir, slug);
  assert.equal(room.status, 'closed');
  assert.equal(room.outcome, '## The call\nDone.\n');
});

test('close with outcome text closes with it as written, and a human-owned room needs that text', async () => {
  const e = env();
  const mine = await open(e, { owner: 'owner' });
  await assert.rejects(e.svc.close(mine.slug), (err) => err.status === 400 && /your outcome/.test(err.message));
  const { room } = await e.svc.close(mine.slug, { outcome: 'My call: yes.' });
  assert.equal(room.status, 'closed');
  assert.equal((await readRoom(e.roomsDir, mine.slug)).outcome, 'My call: yes.\n');
  assert.equal(e.turns.length, 0);
});

test('a closed room refuses posts, deliberate and close (409)', async () => {
  const e = env();
  const { slug } = await open(e, { owner: 'owner', mode: 'deliberate' });
  await e.svc.close(slug, { outcome: 'x' });
  await assert.rejects(e.svc.post(slug, { text: 'hi' }), (err) => err.status === 409);
  await assert.rejects(e.svc.deliberate(slug), (err) => err.status === 409);
  await assert.rejects(e.svc.close(slug), (err) => err.status === 409);
});

test('read adds each seat\'s display name and colour from its agent.md', async () => {
  const e = env();
  const { slug } = await open(e);
  const room = await e.svc.read(slug);
  assert.deepEqual(room.agents.money, { name: 'money', color: '#112233' }, 'the name is the # Agent: heading');
  assert.deepEqual(Object.keys(room.agents).sort(), ['ministry', 'money', 'writer']);
});

test('the real runner: runBackendTurn collects the streamed reply and the turn usage from a backend', async () => {
  const backend = makeFakeBackend({
    script: () => [{ type: 'text_delta', delta: 'hel' }, { type: 'text_delta', delta: 'lo' },
      { type: 'turn_end', text: 'hello', usage: { input: 3, output: 2, cost: { total: 0.5 } } }],
  });
  const seen = [];
  const out = await runBackendTurn(backend, 'prompt', (d) => seen.push(d));
  assert.equal(out.content, 'hello');
  assert.equal(out.errored, null);
  assert.equal(out.usage.cost.total, 0.5);
  assert.deepEqual(seen, ['hel', 'lo']);
  const failing = makeFakeBackend({ script: () => [{ type: 'error', error: 'nope' }] });
  assert.equal((await runBackendTurn(failing, 'p')).errored, 'nope');
});
