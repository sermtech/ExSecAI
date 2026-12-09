/**
 * room-service.js -- rooms of REAL agents (plan docs/plans/2026-11-17-agents-as-individuals-plan.md,
 * Phase 7; rules interviews/agents-as-individuals.md "Rooms"). The store is core/room-store.js;
 * this file runs the agents' turns.
 *
 *   NORMAL mode      only an @mentioned participant replies (cost control); one turn each,
 *                    in mention order, each seeing the replies before it.
 *   DELIBERATE mode  `deliberate()` runs every seated agent once, in seat order, then the
 *                    room's owner writes the verdict into outcome.md and the room closes. A
 *                    room owned by the human (`owner`) is left open with a note instead.
 *   close            the room's owner agent writes outcome.md from the transcript (or the
 *                    caller passes the outcome text, which is how the human closes).
 *
 * A reply always lands in the room it was asked in -- never in a private chat. Councils are not
 * touched: they seat disposable personas (lib/council/); a room seats packs, each speaking from
 * its own role + MEMORY.md (core/agent-role.js).
 *
 * One agent turn = one one-shot model call through the council engine's `runBackendTurn` over a
 * `createSeatBackend` seat with NO tools. Its usage goes into the shared cost ledger per turn.
 *
 * Turns run in a per-room queue, so two posts never interleave their replies. A method that starts
 * turns returns once its work is queued, with `done` (resolves when the queue drains, never
 * rejects: a failed turn is written into the room as a `system` message, not swallowed).
 */
import fsp from 'fs/promises';
import {
  RoomError, OWNER, SYSTEM, createRoom, listRooms, readRoom, appendMessage, closeRoom, parseMentions,
  updateRoom, trashRoom, listTrashedRooms, restoreRoom,
} from '../../../core/room-store.js';
import { agentFile, listPacks } from '../../../core/agent-pack.js';
import { parseAgentFile } from '../../../core/agent-file.js';
import { loadAgentRole, renderAgentRoleBlock } from '../../../core/agent-role.js';
import { statsLog, updateDailyCost } from '../../../core/cost-tracking.js';
import { ensureDir } from '../../../core/file-ops.js';
import { runBackendTurn } from './council/council-engine.js';
import { createSeatBackend, initCouncilSdk } from './council/council-sessions.js';

const bad = (message, status = 400) => new RoomError(message, status);

/** "family-care" -> "Family Care". */
const titleCase = (slug) => slug.split(/[-_.]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');

/**
 * The real turn runner: a fresh tool-less seat for the agent, one prompt, disposed after.
 * The SDK is initialised once, on the first turn.
 * @param {string} projectRoot the data root
 * @returns {(slug: string, prompt: string) => Promise<{content: string, errored: (string|null), usage: (object|null)}>}
 */
export function createBackendTurnRunner(projectRoot) {
  let sdk = null;
  return async (slug, prompt) => {
    sdk ??= initCouncilSdk(projectRoot);
    const seat = { id: slug, label: slug, backend: null, model: null, tools: 'none', context: 'none', skills: [] };
    const backend = await createSeatBackend(seat, { projectRoot, sdk: await sdk, council: null });
    try {
      return await runBackendTurn(backend, prompt);
    } finally {
      try { await backend.dispose(); } catch { /* best-effort */ }
    }
  };
}

/**
 * @param {object} opts
 * @param {string} opts.roomsDir DATA_ROOT/ROOMS
 * @param {string} [opts.roomsTrashDir] where a deleted room is moved (workspace-context.js
 *   `roomsDeletedDir`); without it delete, the trash list and restore answer 501
 * @param {string} opts.agentsDir DATA_ROOT/AGENTS
 * @param {string} opts.memoryDir DATA_ROOT/MEMORY (the shared cost ledger)
 * @param {object} [opts.deps] injectable collaborators (tests)
 */
export function createRoomService({ roomsDir, roomsTrashDir, agentsDir, memoryDir, deps = {} }) {
  const d = {
    runTurn: deps.runTurn,
    loadRole: deps.loadRole ?? loadAgentRole,
    statsLog: deps.statsLog ?? statsLog,
    updateDailyCost: deps.updateDailyCost ?? updateDailyCost,
    now: deps.now ?? (() => new Date()),
  };
  if (typeof d.runTurn !== 'function') throw new Error('createRoomService requires deps.runTurn (see createBackendTurnRunner)');

  /** @type {Map<string, Promise<void>>} the tail of each room's turn queue */
  const queues = new Map();
  const stamp = { now: d.now };

  /** Run `work` after the room's earlier work; the returned promise never rejects. */
  function enqueue(slug, work) {
    const run = (queues.get(slug) ?? Promise.resolve()).then(async () => {
      try {
        await work();
      } catch (err) {
        console.error(`[RoomService] ${slug}: ${err.message}`);
        try { await appendMessage(roomsDir, slug, { from: SYSTEM, text: `Stopped: ${err.message}` }, stamp); } catch { /* room closed meanwhile; the log line above keeps it */ }
      }
    });
    queues.set(slug, run);
    run.then(() => { if (queues.get(slug) === run) queues.delete(slug); });
    return run;
  }

  /** Display name and colour of an agent pack, read from its agent.md; a missing pack still gets a name. */
  async function agentInfo(slug) {
    try {
      const { frontmatter, body } = parseAgentFile(await fsp.readFile(agentFile(agentsDir, slug), 'utf8'));
      const heading = body.match(/^# Agent: (.+)$/m);
      return { name: heading ? heading[1].trim() : titleCase(slug), color: frontmatter.color || null, private: frontmatter.private === 'true' };
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      return { name: titleCase(slug), color: null, missing: true };
    }
  }

  const seated = (room) => [...new Set([room.owner, ...room.participants])].filter((s) => s !== OWNER);

  /** Meta for the owner and every seated agent: `{ [slug]: {name, color} }`. */
  async function agentsOf(room) {
    const out = {};
    for (const slug of seated(room)) {
      const { name, color } = await agentInfo(slug);
      out[slug] = { name, color };
    }
    return out;
  }

  /** Throw 400 naming every slug that is not an agent pack in AGENTS/. */
  async function assertPacks(slugs) {
    const have = new Set(await listPacks(agentsDir));
    const missing = slugs.filter((s) => !have.has(s));
    if (missing.length) throw bad(`No such agent: ${missing.join(', ')} (AGENTS/<slug>/agent.md)`);
  }

  /** Book one turn's spend in the shared ledger, the way a council run does (tokens + USD). */
  function recordCost(slug, agent, usage, status) {
    if (!usage) { console.warn(`[RoomService] ${slug}: @${agent} reported no usage`); return; }
    try {
      ensureDir(memoryDir);
      const usd = usage.cost?.total || 0;
      d.statsLog({ tokens: { input: usage.input || 0, output: usage.output || 0 }, cost: usd }, `room:${slug}`, memoryDir, status);
      if (usd > 0) d.updateDailyCost(usd, memoryDir).catch(() => {});
    } catch (err) {
      console.warn(`[RoomService] cost log failed for ${slug} -`, err.message);
    }
  }

  const transcriptText = (room, info) => room.messages
    .map((m) => `${m.from === OWNER ? 'Owner' : m.from === SYSTEM ? 'Note' : (info[m.from]?.name ?? m.from)}: ${m.text}`)
    .join('\n');

  /** The whole prompt of one agent turn: its role + memory, the room, the transcript, the task. */
  async function buildPrompt(slug, room, task) {
    const { body, memory, skills } = d.loadRole(agentsDir, slug);
    const info = await agentsOf(room);
    const who = [`${OWNER} (the human)`, ...seated(room).map((s) => `@${s} (${info[s].name})`)].join(', ');
    return [
      renderAgentRoleBlock(slug, body, memory, skills),
      `You are @${slug}, speaking in a room: a shared conversation of agents and the owner, titled "${room.title}".`,
      `Mode: ${room.mode}. Room owner: ${room.owner === OWNER ? 'the human owner' : `@${room.owner}`}. Seated: ${who}.`,
      room.messages.length ? `Transcript so far:\n${transcriptText(room, info)}` : 'The room has no messages yet.',
      task,
    ].join('\n\n');
  }

  /** One agent turn over the CURRENT transcript. Returns the reply text, or null after writing a failure note. */
  async function agentTurn(slug, agent, task, status = 'completed') {
    const room = await readRoom(roomsDir, slug);
    const { content, errored, usage } = await d.runTurn(agent, await buildPrompt(agent, room, task));
    recordCost(slug, agent, usage, errored ? 'failed' : status);
    if (errored) {
      await appendMessage(roomsDir, slug, { from: SYSTEM, text: `@${agent} could not answer: ${errored}` }, stamp);
    }
    return content || null;
  }

  const REPLY_TASK = 'You were @mentioned. Reply now, in your own voice and from your own role and memory. '
    + 'Be truthful and concise. Write only your message.';
  const SEAT_TASK = 'The room is deliberating. Give your answer once, in your own voice and from your own role and memory, '
    + 'responding to what was said before you. Be truthful and concise. Write only your message.';
  const OUTCOME_TASK = (what) => `As the room's owner, write ${what} for this room, in Markdown, with exactly these sections:\n`
    + '## The call\n(one or two sentences)\n## Where they agree\n(2-4 bullets)\n## Dissent\n(who disagreed most, and their strongest point; "none" if nobody)\n'
    + '## Next steps\n(who does what, or "none")\nBe faithful to what was actually said. Write only the document.';

  /** The room owner writes outcome.md and the room closes. A failed or empty turn leaves it open (a note says why). */
  async function ownerWritesOutcome(slug, room, what) {
    const text = await agentTurn(slug, room.owner, OUTCOME_TASK(what));
    if (!text) {
      await appendMessage(roomsDir, slug, { from: SYSTEM, text: `@${room.owner} wrote no ${what}; the room stays open. Close it again to retry.` }, stamp);
      return null;
    }
    await closeRoom(roomsDir, slug, text);
    return text;
  }

  /**
   * Run a change to the room itself (rename, archive, delete) as THE work of its queue. The check
   * "nothing is queued" and taking the queue are one synchronous step, so no turn can start between
   * the check and the write: a turn asked for meanwhile is queued BEHIND the change, and a second
   * change is refused. Refused (409) while agents are answering -- their turns re-read and rewrite
   * room.md (a close), and a write made in between would be lost. The caller gets the change's own
   * result or error; the queue itself never rejects.
   */
  function exclusive(slug, work) {
    if (queues.has(slug)) throw bad('This room is busy (agents are answering in it, or it is being changed); try again when it finishes', 409);
    const result = Promise.resolve().then(work);
    const tail = result.then(() => {}, () => {});
    queues.set(slug, tail);
    tail.then(() => { if (queues.get(slug) === tail) queues.delete(slug); });
    return result;
  }

  /** The folder deleted rooms go to, or a 501: the service was built without one. */
  function trashDir() {
    if (!roomsTrashDir) throw bad('Room delete is not wired (createRoomService has no roomsTrashDir)', 501);
    return roomsTrashDir;
  }

  async function openRoom(slug) {
    const room = await readRoom(roomsDir, slug);
    if (room.status !== 'open') throw bad('Room is closed', 409);
    return room;
  }

  return {
    list: () => listRooms(roomsDir),

    /** A room with its transcript, outcome and `agents` (name + colour of every seat). */
    async read(slug) {
      const room = await readRoom(roomsDir, slug);
      return { ...room, agents: await agentsOf(room) };
    },

    /**
     * Open a room. Every agent must be a pack; an agent owner is seated too (it writes the conclusion,
     * so it must be able to be asked).
     */
    async create({ slug, title, owner, participants, mode }) {
      const ownerSeat = typeof owner === 'string' && owner !== OWNER ? [owner] : [];
      const seats = [...new Set([...(Array.isArray(participants) ? participants : []), ...ownerSeat])];
      await assertPacks(seats);
      // A private agent's replies carry its memory into a transcript every seat reads, so it is
      // never seated (owner decision: privacy by absence, interviews/agents-phase0-decisions.md Q3).
      const privateSeats = [];
      for (const s of seats) if ((await agentInfo(s)).private) privateSeats.push(s);
      if (privateSeats.length) {
        throw bad(`A private agent cannot sit in a room (its memory would reach a shared transcript): ${privateSeats.join(', ')}`);
      }
      return createRoom(roomsDir, { slug, title, owner, participants: seats, mode }, stamp);
    },

    /**
     * Post a message. Mentions are checked FIRST (an unknown one refuses the post, nothing is written).
     * In normal mode each @mentioned participant (not the author) then answers in turn; in deliberate
     * mode a post only adds to the transcript -- `deliberate()` is what asks the seats.
     * @returns {Promise<{message: object, mentions: string[], done: Promise<void>}>}
     */
    async post(slug, { from = OWNER, text }) {
      const room = await openRoom(slug);
      const mentions = parseMentions(String(text ?? ''), room.participants).filter((m) => m !== from);
      const message = await appendMessage(roomsDir, slug, { from, text }, stamp);
      const asked = room.mode === 'normal' ? mentions : [];
      const done = asked.length
        ? enqueue(slug, async () => {
          for (const agent of asked) {
            const reply = await agentTurn(slug, agent, REPLY_TASK);
            if (reply) await appendMessage(roomsDir, slug, { from: agent, text: reply }, stamp);
          }
        })
        : Promise.resolve();
      return { message, mentions: asked, done };
    },

    /**
     * Deliberate mode: every participant answers once, in seat order; then the room owner writes the
     * verdict and the room closes. A human-owned room stays open with a note -- the verdict is the human's.
     * @returns {Promise<{done: Promise<void>}>}
     */
    async deliberate(slug) {
      const room = await openRoom(slug);
      if (room.mode !== 'deliberate') throw bad('Only a deliberate-mode room can deliberate', 409);
      const done = enqueue(slug, async () => {
        for (const agent of room.participants) {
          const reply = await agentTurn(slug, agent, SEAT_TASK);
          if (reply) await appendMessage(roomsDir, slug, { from: agent, text: reply }, stamp);
        }
        const now = await openRoom(slug);
        if (now.owner === OWNER) {
          await appendMessage(roomsDir, slug, { from: SYSTEM, text: 'Every seat has answered. The verdict is yours: close the room with your outcome.' }, stamp);
        } else {
          await ownerWritesOutcome(slug, now, 'the verdict');
        }
      });
      return { done };
    },

    /**
     * Close a room. With `outcome` text the room closes with it as written (how the human closes);
     * without, the room owner agent writes it from the transcript. A human-owned room needs the text.
     * @returns {Promise<{room?: object, done: Promise<void>}>}
     */
    async close(slug, { outcome } = {}) {
      const room = await openRoom(slug);
      if (typeof outcome === 'string' && outcome.trim()) {
        const closed = await closeRoom(roomsDir, slug, outcome);
        return { room: closed, done: Promise.resolve() };
      }
      if (room.owner === OWNER) throw bad('This room is owned by you: close it with your outcome text');
      return { done: enqueue(slug, async () => { await ownerWritesOutcome(slug, await openRoom(slug), 'the conclusion'); }) };
    },

    /**
     * Rename (`title`) and/or archive (`archived`) a room: one validated write
     * (core/room-store.js#updateRoom), holding the room's queue (`exclusive`).
     */
    async update(slug, { title, archived } = {}) {
      return exclusive(slug, () => updateRoom(roomsDir, slug, { title, archived }));
    },

    /** Delete = move to the trash folder (core/room-store.js#trashRoom), holding the room's queue. */
    async remove(slug) {
      const dir = trashDir();
      return exclusive(slug, () => trashRoom(roomsDir, slug, { trashDir: dir, now: d.now }));
    },

    async listTrash() { return listTrashedRooms(trashDir()); },
    async restore(name) { return restoreRoom(roomsDir, trashDir(), name); },

    /** Resolves when the room's queued turns have finished (tests, shutdown). */
    idle: (slug) => queues.get(slug) ?? Promise.resolve(),
  };
}
