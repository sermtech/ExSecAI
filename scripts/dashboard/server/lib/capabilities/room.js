/**
 * capabilities/room.js -- the 'room' chat capability: Chief or an owner agent opens a room of real
 * agents when a question crosses areas, posts to it, asks it to deliberate and closes it (plan
 * docs/plans/2026-11-17-agents-as-individuals-plan.md, steps 30-32).
 *
 * Every action is a thin call to /api/rooms (routes/orchestration/rooms.js) through ctx.api; the
 * route and lib/room-service.js own the rules. A room is named by its SLUG, which `open` and `list`
 * print.
 *
 * SPEND: `post`, `deliberate` and `close` can start model turns (a post spends when it @mentions
 * someone; deliberate runs every seat; a close without outcome text has the owner agent write it),
 * so they are `spend` and follow the registry's confirm-card rule. `open`, `list` and `read` spend nothing.
 *
 * `post` takes `as`: the agent that is speaking. A chat key (`ctx.caller`) names a chat, not an agent,
 * so the speaker is stated; the route refuses an agent that is not seated in the room.
 *
 * No action starts a job card, so the job adapter is the registry's minimum: `snapshot` refuses and
 * `watch` watches nothing. A reply arrives in the room (read it with `read`), not as a card.
 */

const TAIL_DEFAULT = 30;

const roomPath = (room) => `/api/rooms/${encodeURIComponent(room)}`;

const ROOM_PARAM = { type: 'string', minLength: 1, description: 'Room slug, as `open` and `list` print it' };

const seatsText = (r) => r.participants.join(', ');

/** One room, one line. */
const roomLine = (r) => `- [${r.slug}] ${r.title} | owner ${r.owner} | ${r.mode} | ${r.status} | seats ${seatsText(r)}`;

export default {
  id: 'room',
  title: 'Room',
  description: 'Rooms are shared conversations of real agents. Open one when a question crosses areas '
    + '(title, an owner who writes the conclusion, the agents to seat); post to it (only @mentioned agents reply; '
    + 'replies land in the room, not in anyone\'s private chat); ask a deliberate-mode room to deliberate '
    + '(every seat answers once, then the owner writes the verdict); close it. Disposable personas are councils, not rooms.',

  actions: {
    list: {
      risk: 'read',
      params: {
        type: 'object',
        properties: { status: { type: 'string', enum: ['open', 'closed', 'all'], description: 'open (default), closed or all' } },
        additionalProperties: false,
      },
      summary: 'The rooms, newest first: slug, title, owner, mode, status, seats.',
      run: async (params, ctx) => {
        const want = params.status ?? 'open';
        const rooms = (await ctx.api('GET', '/api/rooms')).filter((r) => want === 'all' || r.status === want);
        return { text: rooms.length ? rooms.map(roomLine).join('\n') : `No ${want === 'all' ? '' : `${want} `}rooms.` };
      },
    },

    read: {
      risk: 'read',
      params: {
        type: 'object',
        properties: {
          room: ROOM_PARAM,
          tail: { type: 'integer', minimum: 1, maximum: 200, description: `Messages to show, newest last (default ${TAIL_DEFAULT})` },
        },
        required: ['room'],
        additionalProperties: false,
      },
      summary: 'A room\'s recent messages and, once closed, its outcome.',
      run: async (params, ctx) => {
        const r = await ctx.api('GET', roomPath(params.room));
        const tail = params.tail ?? TAIL_DEFAULT;
        const shown = r.messages.slice(-tail);
        const lines = [`Room "${r.title}" [${r.slug}] -- owner ${r.owner}, ${r.mode}, ${r.status}, seats ${seatsText(r)}.`];
        if (r.messages.length > shown.length) lines.push(`(${r.messages.length - shown.length} earlier message(s) not shown)`);
        lines.push(shown.length ? shown.map((m) => `${m.from}: ${m.text}`).join('\n') : 'No messages yet.');
        if (r.outcome) lines.push('', `Outcome:\n${r.outcome.trim()}`);
        return { text: lines.join('\n') };
      },
    },

    open: {
      risk: 'write',
      params: {
        type: 'object',
        properties: {
          title: { type: 'string', minLength: 1, maxLength: 120, description: 'One line: the question or topic' },
          owner: { type: 'string', minLength: 1, description: 'The agent slug that writes the conclusion, or "owner" for the human' },
          participants: { type: 'array', items: { type: 'string', minLength: 1 }, description: 'Agent slugs to seat; an agent owner is seated too' },
          mode: { type: 'string', enum: ['normal', 'deliberate'], description: 'normal (default): only @mentioned agents reply; deliberate: every seat answers once on request' },
        },
        required: ['title', 'owner', 'participants'],
        additionalProperties: false,
      },
      summary: 'Open a room of agents; nothing runs until someone posts with an @mention (or a deliberate-mode room deliberates).',
      run: async (params, ctx) => {
        const r = await ctx.api('POST', '/api/rooms', {
          title: params.title, owner: params.owner, participants: params.participants, mode: params.mode,
        });
        return { text: `Opened room "${r.title}" [${r.slug}] -- owner ${r.owner}, seats ${seatsText(r)}, ${r.mode} mode.` };
      },
    },

    post: {
      risk: 'spend',
      title: (params) => `Room ${params.room}: post`,
      params: {
        type: 'object',
        properties: {
          room: ROOM_PARAM,
          as: { type: 'string', minLength: 1, description: 'The agent slug that is speaking (must be seated in the room)' },
          text: { type: 'string', minLength: 1, description: 'The message; @<slug> asks that seated agent to reply (an unknown @name is refused)' },
        },
        required: ['room', 'as', 'text'],
        additionalProperties: false,
      },
      summary: 'Post a message as an agent; each @mentioned agent then replies in the room (normal mode).',
      describe: (params) => `Post to room ${params.room} as @${params.as}. Every @mentioned agent answers, which spends money.`,
      run: async (params, ctx) => {
        const { mentions } = await ctx.api('POST', `${roomPath(params.room)}/messages`, { from: params.as, text: params.text });
        return {
          text: mentions.length
            ? `Queued: ${mentions.map((m) => `@${m}`).join(', ')} will answer in room ${params.room}. Read it later with read.`
            : `Posted to room ${params.room}; nobody was asked to reply.`,
        };
      },
    },

    deliberate: {
      risk: 'spend',
      title: (params) => `Room ${params.room}: deliberate`,
      params: {
        type: 'object',
        properties: { room: ROOM_PARAM },
        required: ['room'],
        additionalProperties: false,
      },
      summary: 'Deliberate-mode room: every seat answers once, then the owner writes the verdict into outcome.md.',
      describe: (params) => `Have every seat of room ${params.room} answer once, then the room's owner write the verdict. This spends money.`,
      run: async (params, ctx) => {
        await ctx.api('POST', `${roomPath(params.room)}/deliberate`);
        return { text: `Queued: room ${params.room} is deliberating. Read it later with read.` };
      },
    },

    close: {
      risk: 'spend',
      title: (params) => `Room ${params.room}: close`,
      params: {
        type: 'object',
        properties: {
          room: ROOM_PARAM,
          outcome: { type: 'string', minLength: 1, description: 'Close with this text as written; omit to have the room\'s owner agent write the conclusion' },
        },
        required: ['room'],
        additionalProperties: false,
      },
      summary: 'Close a room: with outcome text as given, or the owner agent writes the conclusion.',
      describe: (params) => (params.outcome
        ? `Close room ${params.room} with the given outcome.`
        : `Close room ${params.room}: its owner agent writes the conclusion, which spends money.`),
      run: async (params, ctx) => {
        const body = params.outcome ? { outcome: params.outcome } : {};
        const res = await ctx.api('POST', `${roomPath(params.room)}/close`, body);
        return { text: res.room ? `Room ${params.room} is closed.` : `Queued: the owner of room ${params.room} is writing the conclusion; the room closes when it is written.` };
      },
    },
  },

  job: {
    snapshot: async (id) => { throw new Error(`room actions start no jobs; there is no room job ${JSON.stringify(id)}`); },
    watch: () => [],
  },
};
