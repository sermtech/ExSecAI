import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { CouncilService } from '../scripts/dashboard/server/lib/council-service.js';

function tmpRoot() { return fs.mkdtempSync(path.join(os.tmpdir(), 'council-svc-')); }
// Let _startRun progress past its `await initSdk` so runCouncil (and ctx) exists.
const flush = () => new Promise((r) => setImmediate(r));

// Fake deps: runCouncil stays pending (council "runs") and captures its ctx.
function fakeDeps(extra = {}) {
  const captured = {};
  return {
    captured,
    deps: {
      initSdk: async () => ({}),
      createSeatBackend: async () => ({ dispose() {} }),
      synthesizeVerdict: async () => ({ markdown: 'verdict' }),
      runCouncil: (ctx) => { captured.ctx = ctx; ctx.emit('council_start', {}); return new Promise(() => {}); },
      expand: async () => ({ result: { archetypes: [{ name: 'Analyst', persona: 'data', temperature: 0.3 }] } }),
      ...extra,
    },
  };
}

test('create from template populates the panel and persists', () => {
  const root = tmpRoot();
  const svc = new CouncilService(root, fakeDeps().deps);
  const c = svc.create({ question: 'Scale in?', template: 'trading-desk' });
  assert.ok(c.panel.length >= 3, 'template seats applied');
  assert.equal(svc.get(c.id).question, 'Scale in?');
});

test('create with no panel and no template rejects (400)', () => {
  const root = tmpRoot();
  const svc = new CouncilService(root, fakeDeps().deps);
  assert.throws(() => svc.create({ question: 'Q' }), (e) => e.status === 400);
});

test('createFromConfig validates via the builder (rejects empty panel)', () => {
  const root = tmpRoot();
  const svc = new CouncilService(root, fakeDeps().deps);
  assert.throws(() => svc.createFromConfig({ question: 'Q', panel: [] }), (e) => e.status === 400);
  const ok = svc.createFromConfig({ question: 'Q', panel: [{ label: 'A' }] });
  assert.ok(ok.id);
});

test('get on a missing council throws 404', () => {
  const svc = new CouncilService(tmpRoot(), fakeDeps().deps);
  assert.throws(() => svc.get('council_nope'), (e) => e.status === 404);
});

test('start sets running; starting again throws 409', () => {
  const root = tmpRoot();
  const svc = new CouncilService(root, fakeDeps().deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }] });
  const r = svc.start(c.id);
  assert.equal(r.status, 'running');
  assert.equal(svc.isRunning(c.id), true);
  assert.throws(() => svc.start(c.id), (e) => e.status === 409);
});

test('inject throws 409 when idle, pushes a command when running', async () => {
  const root = tmpRoot();
  const f = fakeDeps();
  const svc = new CouncilService(root, f.deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }] });
  assert.throws(() => svc.inject(c.id, 'hi'), (e) => e.status === 409);
  svc.start(c.id);
  await flush();
  svc.inject(c.id, 'WATCH THE GAP', 'You');
  const cmds = f.captured.ctx.getCommands();
  assert.equal(cmds[0].type, 'inject');
  assert.match(cmds[0].content, /WATCH THE GAP/);
});

test('stop pushes a stop command; idle stop is a no-op', async () => {
  const root = tmpRoot();
  const f = fakeDeps();
  const svc = new CouncilService(root, f.deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }] });
  assert.equal(svc.stop(c.id).status, 'idle', 'idle stop no-ops');
  svc.start(c.id);
  await flush();
  svc.stop(c.id);
  assert.equal(f.captured.ctx.getCommands()[0].type, 'stop');
});

test('subscribe replays the finalized transcript first', () => {
  const root = tmpRoot();
  const svc = new CouncilService(root, fakeDeps().deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }] });
  // append a finalized message through the store directly
  const store = svc._deps.store;
  store.appendMessage(root, c.folder, { speaker: 'a', label: 'A', round: 1, content: 'prior' });
  const seen = [];
  svc.subscribe(c.id, (evt) => seen.push(evt));
  assert.equal(seen[0].type, 'replay');
  assert.equal(seen[0].data.messages.length, 1);
  assert.equal(seen[0].data.messages[0].content, 'prior');
});

test('subscribe forwards live events while running', async () => {
  const root = tmpRoot();
  const f = fakeDeps();
  const svc = new CouncilService(root, f.deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }] });
  svc.start(c.id);
  await flush();
  const seen = [];
  svc.subscribe(c.id, (evt) => seen.push(evt));
  f.captured.ctx.emit('message', { message: { content: 'live' } });
  assert.ok(seen.some((e) => e.type === 'message' && e.data.message.content === 'live'));
});

test('subscribe emits stream_end when the run finishes (SSE can close)', async () => {
  const root = tmpRoot();
  // runCouncil that completes immediately -> _startRun finally emits 'done'
  const f = fakeDeps({ runCouncil: async (ctx) => { ctx.emit('council_start', {}); } });
  const svc = new CouncilService(root, f.deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }] });
  svc.start(c.id);
  const seen = [];
  svc.subscribe(c.id, (evt) => seen.push(evt)); // run still registered (initSdk pending)
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(seen.some((e) => e.type === 'stream_end'), 'stream_end fired on completion');
});

test('update edits persona/instructions/tools and persists, keeping seat ids', () => {
  const root = tmpRoot();
  const svc = new CouncilService(root, fakeDeps().deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A', persona: 'old' }] });
  const seatId = c.panel[0].id;
  const updated = svc.update(c.id, {
    panel: [{ id: seatId, label: 'A', persona: 'new persona', instructions: 'be brief', tools: 'read-only' }],
  });
  assert.equal(updated.panel[0].id, seatId, 'seat id preserved');
  assert.equal(updated.panel[0].persona, 'new persona');
  assert.equal(updated.panel[0].instructions, 'be brief');
  assert.equal(updated.panel[0].tools, 'read-only');
  assert.equal(svc.get(c.id).panel[0].persona, 'new persona', 'persisted to disk');
});

test('update can add and remove seats and edit question/workflow/rounds', () => {
  const root = tmpRoot();
  const svc = new CouncilService(root, fakeDeps().deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }, { label: 'B' }] });
  const updated = svc.update(c.id, {
    question: 'New Q', workflow: 'quick', rounds: 5,
    panel: [{ label: 'A' }, { label: 'C' }, { label: 'D' }],
  });
  assert.equal(updated.question, 'New Q');
  assert.equal(updated.workflow, 'quick');
  assert.equal(updated.rounds, 5);
  assert.deepEqual(updated.panel.map((s) => s.label), ['A', 'C', 'D']);
});

test('update coerces a bad tools/backend enum via the store', () => {
  const root = tmpRoot();
  const svc = new CouncilService(root, fakeDeps().deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }] });
  const updated = svc.update(c.id, { panel: [{ label: 'A', tools: 'garbage', backend: 'weird' }] });
  assert.equal(updated.panel[0].tools, 'none');
  assert.equal(updated.panel[0].backend, 'pi');
});

test('update preserves the existing transcript (non-destructive)', () => {
  const root = tmpRoot();
  const svc = new CouncilService(root, fakeDeps().deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }] });
  svc._deps.store.appendMessage(root, c.folder, { speaker: 'a', label: 'A', round: 1, content: 'kept' });
  const updated = svc.update(c.id, { question: 'edited' });
  assert.equal(updated.messages.length, 1);
  assert.equal(updated.messages[0].content, 'kept');
});

test('update throws 409 while the council is running', async () => {
  const root = tmpRoot();
  const f = fakeDeps();
  const svc = new CouncilService(root, f.deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }] });
  svc.start(c.id);
  await flush();
  assert.throws(() => svc.update(c.id, { question: 'nope' }), (e) => e.status === 409);
});

test('update on a missing council throws 404', () => {
  const svc = new CouncilService(tmpRoot(), fakeDeps().deps);
  assert.throws(() => svc.update('council_nope', { question: 'x' }), (e) => e.status === 404);
});

test('update rejects an empty panel (400) without persisting it', () => {
  const root = tmpRoot();
  const svc = new CouncilService(root, fakeDeps().deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }] });
  assert.throws(() => svc.update(c.id, { panel: [] }), (e) => e.status === 400);
  assert.equal(svc.get(c.id).panel.length, 1, 'original panel preserved on disk');
});

test('start clears the prior transcript and verdict for a fresh deliberation', () => {
  const root = tmpRoot();
  const svc = new CouncilService(root, fakeDeps().deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }] });
  const store = svc._deps.store;
  store.appendMessage(root, c.folder, { speaker: 'a', label: 'A', round: 1, content: 'old run' });
  const loaded = store.loadCouncil(root, c.folder);
  loaded.verdict = { markdown: 'old verdict' };
  store.saveCouncil(root, c.folder, loaded);
  svc.start(c.id);
  assert.equal(store.readMessages(root, c.folder).length, 0, 'prior transcript cleared');
  assert.equal(svc.get(c.id).verdict, null, 'prior verdict cleared');
});

test('continueRun appends the steer, sets running, and passes resume to the engine', async () => {
  const root = tmpRoot();
  const f = fakeDeps();
  const svc = new CouncilService(root, f.deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }] });
  const store = svc._deps.store;
  store.appendMessage(root, c.folder, { speaker: 'a', label: 'A', round: 2, content: 'prior take' });
  const loaded = store.loadCouncil(root, c.folder);
  loaded.status = 'complete'; loaded.currentRound = 2;
  store.saveCouncil(root, c.folder, loaded);

  const r = svc.continueRun(c.id, { message: 'keep going', rounds: 2 });
  assert.equal(r.status, 'running');
  await flush();
  const ctx = f.captured.ctx;
  assert.ok(ctx.resume, 'resume passed to the engine');
  assert.equal(ctx.resume.startRound, 3, 'startRound = currentRound + 1');
  assert.equal(ctx.resume.rounds, 2);
  assert.ok(ctx.resume.transcript.some(m => m.speaker === 'user' && /keep going/.test(m.content)), 'steer appended as a user message');
  assert.ok(ctx.resume.transcript.some(m => /prior take/.test(m.content)), 'prior transcript carried');
});

test('continueRun: 409 when nothing to continue, 409 when running', async () => {
  const root = tmpRoot();
  const f = fakeDeps();
  const svc = new CouncilService(root, f.deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }] });
  assert.throws(() => svc.continueRun(c.id, { rounds: 1 }), (e) => e.status === 409, 'idle/no transcript -> 409');
  svc.start(c.id);
  await flush();
  assert.throws(() => svc.continueRun(c.id, { rounds: 1 }), (e) => e.status === 409, 'already running -> 409');
});

test('suggestPanel maps archetypes to a panel', async () => {
  const svc = new CouncilService(tmpRoot(), fakeDeps().deps);
  const panel = await svc.suggestPanel('How risky is this trade?');
  assert.equal(panel[0].label, 'Analyst');
  assert.equal(panel[0].backend, 'pi');
});

test('update persists a schedule field and clears it with null', () => {
  const root = tmpRoot();
  const svc = new CouncilService(root, fakeDeps().deps);
  const c = svc.create({ name: 'Weekly review', question: 'Q?', panel: [{ label: 'A', persona: 'a' }] });
  const updated = svc.update(c.id, { schedule: 'weekly Monday 9:00 AM' });
  assert.equal(updated.schedule, 'weekly Monday 9:00 AM');
  const cleared = svc.update(c.id, { schedule: null });
  assert.equal(cleared.schedule, null);
});

test('update accepts the council-level backend/model and clears them back to inherit', () => {
  const root = tmpRoot();
  const svc = new CouncilService(root, fakeDeps().deps);
  const c = svc.create({ name: 'Cascade', panel: [{ label: 'A' }] });
  assert.equal(c.backend, null, 'created councils inherit');
  assert.equal(c.model, null);
  const updated = svc.update(c.id, { backend: 'claude-code', model: 'opus' });
  assert.equal(updated.backend, 'claude-code');
  assert.equal(updated.model, 'opus');
  assert.equal(svc.get(c.id).backend, 'claude-code', 'persisted to disk');
  assert.equal(svc.get(c.id).model, 'opus');
  const cleared = svc.update(c.id, { backend: null, model: null });
  assert.equal(cleared.backend, null, 'null clears back to inherit');
  assert.equal(cleared.model, null);
});

test('update refuses a backend/model edit while the council is running (409)', async () => {
  const root = tmpRoot();
  const f = fakeDeps();
  const svc = new CouncilService(root, f.deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }] });
  svc.start(c.id);
  await flush();
  // The engine calls saveCouncil after every turn (cost watermark), so a mid-run
  // edit would be clobbered -- the 409 guard must cover the new fields too.
  assert.throws(() => svc.update(c.id, { backend: 'claude-code' }), (e) => e.status === 409);
  assert.throws(() => svc.update(c.id, { model: 'opus' }), (e) => e.status === 409);
});

test('a council-level model/backend edit leaves a pinned seat untouched', () => {
  const root = tmpRoot();
  const svc = new CouncilService(root, fakeDeps().deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'Pinned', backend: 'claude', model: 'sonnet' }] });
  const before = JSON.parse(JSON.stringify(svc.get(c.id).panel));
  svc.update(c.id, { backend: 'claude-code', model: 'opus' });
  assert.deepEqual(svc.get(c.id).panel, before, 'seat fields untouched by a council-level change');
});

test('the running council is handed to createSeatBackend so seats inherit its backend/model', async () => {
  const root = tmpRoot();
  let seatCtx = null;
  const f = fakeDeps({ createSeatBackend: async (seat, ctx) => { seatCtx = ctx; return { dispose() {} }; } });
  const svc = new CouncilService(root, f.deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }] });
  svc.update(c.id, { backend: 'claude-code', model: 'opus' });
  svc.start(c.id);
  await flush();
  await f.captured.ctx.createSeatBackend({ id: 'seat-1', backend: null, model: null });
  assert.ok(seatCtx, 'createSeatBackend was called');
  assert.equal(seatCtx.council.backend, 'claude-code');
  assert.equal(seatCtx.council.model, 'opus');
});

test('exportVerdict appends a record to MEMORY/knowledge/council-verdicts.md', () => {
  const root = tmpRoot();
  const svc = new CouncilService(root, fakeDeps().deps);
  const c = svc.create({ name: 'Export me', question: 'Q?', panel: [{ label: 'A', persona: 'a' }] });
  // simulate a finished run with a verdict
  const store = svc._deps.store;
  const council = store.loadCouncil(root, c.folder);
  council.verdict = { markdown: '## The call\nDo it.' };
  store.saveCouncil(root, c.folder, council);

  const res = svc.exportVerdict(c.id);
  const target = path.join(root, 'MEMORY', 'knowledge', 'council-verdicts.md');
  assert.ok(fs.existsSync(target));
  const content = fs.readFileSync(target, 'utf8');
  assert.match(content, /Do it\./);
  assert.match(content, /Export me/);
  assert.equal(res.file, target);

  // second export appends, does not clobber
  svc.exportVerdict(c.id);
  const twice = fs.readFileSync(target, 'utf8');
  assert.equal(twice.split('Do it.').length, 3);
});

test('exportVerdict throws 409 when council has no verdict', () => {
  const root = tmpRoot();
  const svc = new CouncilService(root, fakeDeps().deps);
  const c = svc.create({ name: 'No verdict', question: 'Q?', panel: [{ label: 'A', persona: 'a' }] });
  assert.throws(() => svc.exportVerdict(c.id), (e) => e.status === 409);
});

test('saveAsTemplate appends and templates() includes it alongside built-ins', () => {
  const root = tmpRoot();
  const svc = new CouncilService(root, fakeDeps().deps);
  const c = svc.create({ name: 'My setup', panel: [{ label: 'A' }] });
  svc.saveAsTemplate(c.id, 'Reusable');
  const tpls = svc.templates();
  assert.ok(tpls.length >= 9, 'built-ins + 1 saved');
  assert.ok(tpls.some((t) => t.name === 'Reusable' && t.kind === 'user'));
});

test('a completed run logs council cost to the memory ledger and daily budget', async () => {
  const root = tmpRoot();
  const f = fakeDeps({
    runCouncil: async (ctx) => {
      ctx.emit('council_start', {});
      ctx.council.status = 'complete';
      ctx.council.cost = {
        total: { input: 40, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 60, totalUsd: 0.01, turns: 2 },
        perSeat: {},
      };
    },
  });
  const svc = new CouncilService(root, f.deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }] });
  svc.start(c.id);
  await new Promise((r) => setTimeout(r, 25));
  const eventsPath = path.join(root, 'MEMORY', 'events.jsonl');
  const lines = fs.readFileSync(eventsPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const stats = lines.filter((e) => e.type === 'stats' && e.task === `council:${c.id}`);
  assert.equal(stats.length, 1, 'exactly one stats entry for the council');
  assert.equal(stats[0].tokens.input, 40);
  assert.ok(Math.abs(stats[0].cost - 0.01) < 1e-9);
  const daily = JSON.parse(fs.readFileSync(path.join(root, 'MEMORY', 'daily_cost.json'), 'utf8'));
  assert.ok(Math.abs(daily.total_usd - 0.01) < 1e-9);
});

test('a continued run logs only the cost delta (no double count)', async () => {
  const root = tmpRoot();
  let runN = 0;
  const f = fakeDeps({
    runCouncil: async (ctx) => {
      runN++;
      ctx.emit('council_start', {});
      ctx.council.status = 'complete';
      if (runN === 1) {
        // First run: seed a message (continueRun requires a transcript) + cost.
        ctx.appendMessage({ speaker: 's1', label: 'A', round: 1, content: 'hi' });
        ctx.council.cost = {
          total: { input: 40, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 60, totalUsd: 0.01, turns: 2 },
          perSeat: {},
        };
      } else {
        // Continued run: cost grows CUMULATIVELY on the same council.
        const t = ctx.council.cost.total;
        t.input += 10; t.output += 5; t.totalTokens += 15; t.totalUsd += 0.005; t.turns += 1;
      }
      ctx.saveCouncil(ctx.council);
    },
  });
  const svc = new CouncilService(root, f.deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }] });
  svc.start(c.id);
  await new Promise((r) => setTimeout(r, 25));
  svc.continueRun(c.id, { rounds: 1 });
  await new Promise((r) => setTimeout(r, 25));
  const lines = fs.readFileSync(path.join(root, 'MEMORY', 'events.jsonl'), 'utf8')
    .trim().split('\n').map((l) => JSON.parse(l));
  const stats = lines.filter((e) => e.type === 'stats' && e.task === `council:${c.id}`);
  assert.equal(stats.length, 2, 'one stats entry per run');
  const summed = stats.reduce((s, e) => s + e.cost, 0);
  assert.ok(Math.abs(summed - 0.015) < 1e-9, 'stats deltas sum to the final total');
  const daily = JSON.parse(fs.readFileSync(path.join(root, 'MEMORY', 'daily_cost.json'), 'utf8'));
  assert.ok(Math.abs(daily.total_usd - 0.015) < 1e-9, 'daily budget equals the final total');
});

test('a failed council run still logs its spend (status failed)', async () => {
  const root = tmpRoot();
  const f = fakeDeps({
    runCouncil: async (ctx) => {
      ctx.emit('council_start', {});
      ctx.council.cost = {
        total: { input: 30, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 40, totalUsd: 0.02, turns: 1 },
        perSeat: {},
      };
      throw new Error('seat exploded');
    },
  });
  const svc = new CouncilService(root, f.deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }] });
  svc.start(c.id);
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(svc.get(c.id).status, 'failed');
  const lines = fs.readFileSync(path.join(root, 'MEMORY', 'events.jsonl'), 'utf8')
    .trim().split('\n').map((l) => JSON.parse(l));
  const stats = lines.filter((e) => e.type === 'stats' && e.task === `council:${c.id}`);
  assert.equal(stats.length, 1, 'failed run logged once');
  assert.equal(stats[0].status, 'failed');
  assert.ok(Math.abs(stats[0].cost - 0.02) < 1e-9);
});
