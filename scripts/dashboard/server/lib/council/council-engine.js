/**
 * council-engine.js -- the deliberation loop. Backend-agnostic: it depends only
 * on the AgentBackend contract (prompt/subscribe/abort/dispose + normalized
 * text_delta/turn_end/error events) and on injected side-effects (emit,
 * appendMessage, saveCouncil, createSeatBackend, getCommands, synthesizeVerdict),
 * so it is fully unit-testable with makeFakeBackend.
 *
 * Workflows:
 *   full                 round-robin all seats x rounds, convergence auto-stop
 *   quick                exactly one round, then verdict
 *   debate-to-consensus  round-robin until convergence OR rounds cap (== full loop)
 *   fanout               each seat answers once in parallel, no shared transcript
 *
 * Events: council_start, round_start, speaker_start, token, message, round_end,
 *         converged, verdict, verdict_error, error, speaker_error, usage_missing,
 *         council_end.
 */
import { hasConverged } from './council-convergence.js';
import { emptyUsage, addUsage } from '../../../../core/usage-accumulator.js';

/** Assemble a seat's turn prompt: persona + instructions + question + brief + running transcript. */
function buildPrompt(council, seat, transcript) {
  const parts = [seat.persona || `You are ${seat.label}.`];
  if (seat.instructions) parts.push(`Standing instructions: ${seat.instructions}`);
  parts.push(`The council is deliberating this question:\n${council.question}`);
  if (council.brief) parts.push(`Background:\n${council.brief}`);
  if (transcript.length) {
    parts.push('Discussion so far:\n' + transcript.map(m => `${m.label}: ${m.content}`).join('\n'));
  }
  if (seat.canEnd) {
    parts.push('If you are convinced the discussion has reached a clear, stable conclusion and more rounds would add nothing, end your message with the token [CONCLUDE].');
  }
  parts.push(`You are ${seat.label}. Give your contribution now, in your own voice -- respond to others. Be truthful and concise.`);
  return parts.join('\n\n');
}

/**
 * Normalize a backend's turn_end into the usage-accumulator's Pi-shaped Usage
 * ({ input, output, cacheRead, cacheWrite, totalTokens, cost: { total } }).
 * - Pi seats attach `ev.usage` already in that shape WITH a cost object -> pass through.
 * - Claude seats emit `ev.cost` (total_cost_usd, a number) and an Anthropic-shaped
 *   `ev.usage` ({ input_tokens, output_tokens, ... }); map both into the Pi shape
 *   so Claude cost is real, not invented. Missing tokens -> 0 (truthful).
 * - A COST-FREE turn (free-model bridges report tokens and no cost at all) is
 *   still real telemetry: accrue its tokens with USD 0, mirroring thread-manager
 *   (which accrues raw usage unconditionally). Requiring a cost object here used
 *   to discard the turn count and the tokens too -- silent data loss.
 * Returns null ONLY when the turn carried no usage signal whatsoever; the caller
 * makes that loud.
 */
function normalizeTurnUsage(ev) {
  const hasCost = typeof ev.cost === 'number';
  if (ev.usage && typeof ev.usage.cost === 'object' && ev.usage.cost) return ev.usage; // Pi shape
  if (!ev.usage && !hasCost) return null;
  const u = ev.usage || {};
  // Accept both the Anthropic key set (Claude) and the Pi key set (cost-free Pi turns).
  const input = u.input_tokens ?? u.input ?? 0;
  const output = u.output_tokens ?? u.output ?? 0;
  const cacheRead = u.cache_read_input_tokens ?? u.cacheRead ?? 0;
  const cacheWrite = u.cache_creation_input_tokens ?? u.cacheWrite ?? 0;
  return {
    input, output, cacheRead, cacheWrite,
    totalTokens: u.totalTokens ?? (input + output + cacheRead + cacheWrite),
    cost: { total: hasCost ? ev.cost : 0 },
  };
}

/** Detect + strip the agent conclusion sentinel from a turn's content. */
function detectConclude(content) {
  const concluded = /\[CONCLUDE\]/i.test(content);
  return { concluded, content: concluded ? content.replace(/\[CONCLUDE\]/ig, '').trim() : content };
}

/**
 * One one-shot model turn over an AgentBackend: send `text`, collect the streamed reply and
 * the turn's usage. The ONE runner of a single turn, shared by council seats (runTurn) and
 * room agent turns (lib/room-service.js). Never throws: a failure comes back as `errored`.
 * @param {object} backend an AgentBackend
 * @param {string} text the whole prompt
 * @param {(delta: string) => void} [onDelta] called per streamed text delta
 * @returns {Promise<{content:string, errored:(string|null), usage:(object|null)}>}
 */
export async function runBackendTurn(backend, text, onDelta) {
  let reply = '';
  let errored = null;
  // Per-turn usage from the backend's turn_end; both Pi and Claude payload
  // shapes are mapped by normalizeTurnUsage. Null when no cost signal arrived.
  let usage = null;
  const unsub = backend.subscribe((ev) => {
    if (ev.type === 'text_delta') { reply += ev.delta; if (onDelta) onDelta(ev.delta); }
    else if (ev.type === 'turn_end') { if (ev.text) reply = ev.text; const u = normalizeTurnUsage(ev); if (u) usage = u; }
    else if (ev.type === 'error') { errored = ev.error; }
  });
  try {
    await backend.prompt({ text });
  } catch (err) {
    errored = err.message;
  } finally {
    unsub();
  }
  return { content: reply.trim(), errored, usage };
}

/**
 * Stream one seat's turn over its backend. Emits speaker_start, per-token, and
 * (on failure) speaker_error. Returns the trimmed content and any error -- the
 * caller decides what to do with it (transcript handling differs per workflow).
 * @returns {Promise<{content:string, errored:(string|null), usage:(object|null)}>}
 */
async function runTurn({ seat, round, council, transcript, backend, emit }) {
  emit('speaker_start', { speaker: seat.id, label: seat.label, round });
  const result = await runBackendTurn(backend, buildPrompt(council, seat, transcript),
    (delta) => emit('token', { speaker: seat.id, delta }));
  if (result.errored) emit('speaker_error', { speaker: seat.id, error: result.errored, round });
  return result;
}

/** Run one seat's streaming turn; persist + emit the finalized message. */
async function speak({ seat, round, council, transcript, backend, emit, appendMessage }) {
  const { content: raw, errored, usage } = await runTurn({ seat, round, council, transcript, backend, emit });
  // Don't pollute the transcript / convergence (jaccard('','')===1) with an
  // empty failed turn. A partial response is kept.
  if (errored && !raw) return null;
  // The conclusion sentinel is detected on every turn but only honored for a
  // canEnd seat (checked by the caller); strip it either way so it never shows.
  const { concluded, content } = detectConclude(raw);
  const msg = appendMessage({ speaker: seat.id, label: seat.label, round, content });
  transcript.push(msg);
  emit('message', { message: msg });
  return { msg, concluded, usage };
}

/**
 * Accumulate one seat turn's usage onto the council (total + perSeat) and
 * persist it. Persisting per turn mirrors the thread manager: a mid-run crash
 * must not lose real billed spend (the final save alone would).
 *
 * A turn that reported NO usage at all is a telemetry hole, not a free turn, so
 * it emits `usage_missing` naming the seat. Loud, not fatal: losing a whole
 * deliberation because one turn lacked telemetry would be worse than the gap.
 * An already-errored turn is exempt -- speaker_error has named it.
 */
function accrueCost(council, seat, usage, saveCouncil, { emit, round, errored = null }) {
  if (!usage) {
    if (!errored) emit('usage_missing', { speaker: seat.id, label: seat.label, round });
    return;
  }
  if (!council.cost) council.cost = { total: emptyUsage(), perSeat: {} };
  council.cost.total = addUsage(council.cost.total, usage);
  council.cost.perSeat[seat.id] = addUsage(council.cost.perSeat[seat.id] || emptyUsage(), usage);
  saveCouncil(council);
}

/** Drain queued commands between speakers. Returns true if a stop was requested. */
function drain({ getCommands, transcript, round, emit, appendMessage }) {
  let stop = false;
  for (const cmd of getCommands() || []) {
    if (cmd.type === 'stop') stop = true;
    else if (cmd.type === 'inject') {
      const msg = appendMessage({ speaker: 'user', label: cmd.sender || 'You', round, content: cmd.content || '' });
      transcript.push(msg);
      emit('message', { message: msg });
    }
  }
  return stop;
}

/**
 * Run a council to completion.
 * @param {object} ctx injected dependencies (see file header)
 * @returns {Promise<object>} the council, mutated with final status/verdict/currentRound
 */
export async function runCouncil(ctx) {
  const { council, emit, getCommands, createSeatBackend, appendMessage, saveCouncil, synthesizeVerdict, resume } = ctx;
  emit('council_start', { id: council.id, workflow: resume ? 'continue' : council.workflow, rounds: council.rounds });

  // Per-run usage accumulator (total + perSeat). Preserved across a continue so
  // resumed runs add to the prior cost. Shape: { total: Usage, perSeat: {id:Usage} }.
  if (!council.cost) council.cost = { total: emptyUsage(), perSeat: {} };

  const created = [];
  const backends = {};
  try {
    for (const seat of council.panel) {
      const b = await createSeatBackend(seat); // factory is async (Pi/Claude); await it
      backends[seat.id] = b;
      created.push(b);
    }

    // Continue (resume) seeds the prior transcript so fresh seat sessions pick up
    // from where it stopped; buildPrompt re-injects the whole thing each turn.
    const transcript = resume ? [...resume.transcript] : [];
    let stopped = false;

    if (!resume && council.workflow === 'fanout') {
      // Each seat answers once, in parallel, over an empty transcript (no shared
      // discussion); results are collected into the transcript as they finish.
      await Promise.all(council.panel.map(async (seat) => {
        const { content, errored, usage } = await runTurn({
          seat, round: 1, council, transcript: [], backend: backends[seat.id], emit,
        });
        accrueCost(council, seat, usage, saveCouncil, { emit, round: 1, errored });
        if (errored && !content) return;
        const msg = appendMessage({ speaker: seat.id, label: seat.label, round: 1, content });
        transcript.push(msg);
        emit('message', { message: msg });
      }));
      council.currentRound = 1;
    } else {
      // Continue always runs round-robin (no fanout/quick special-casing).
      const startRound = resume ? resume.startRound : 1;
      const endRound = resume ? (resume.startRound + resume.rounds - 1) : (council.workflow === 'quick' ? 1 : council.rounds);
      const useConvergence = resume ? true : council.workflow !== 'quick';
      let prevBySpeaker = {};
      for (let round = startRound; round <= endRound; round++) {
        emit('round_start', { round });
        council.currentRound = round;
        const roundMsgs = [];
        let endedBy = null;
        for (const seat of council.panel) {
          if (drain({ getCommands, transcript, round, emit, appendMessage })) { stopped = true; break; }
          const r = await speak({ seat, round, council, transcript, backend: backends[seat.id], emit, appendMessage });
          if (r) {
            accrueCost(council, seat, r.usage, saveCouncil, { emit, round });
            roundMsgs.push({ speaker: seat.id, content: r.msg.content });
            if (r.concluded && seat.canEnd) endedBy = seat; // honored only for canEnd seats
          }
        }
        emit('round_end', { round });
        if (stopped) break;
        // Finish the round, then let a canEnd seat close the council (verdict still synthesizes).
        if (endedBy) { emit('concluded', { round, speaker: endedBy.id, label: endedBy.label }); break; }
        if (useConvergence && hasConverged(prevBySpeaker, roundMsgs, 0.7)) {
          emit('converged', { round });
          break;
        }
        prevBySpeaker = {};
        for (const m of roundMsgs) prevBySpeaker[m.speaker] = m.content;
      }
    }

    council.status = stopped ? 'stopped' : 'complete';

    if (!stopped) {
      try {
        const verdict = await synthesizeVerdict(council, transcript);
        council.verdict = verdict;
        emit('verdict', { verdict });
      } catch (err) {
        emit('verdict_error', { error: err.message });
      }
    }

    saveCouncil(council);
    emit('council_end', { status: council.status });
    return council;
  } catch (err) {
    council.status = 'failed';
    emit('error', { error: err.message });
    saveCouncil(council);
    emit('council_end', { status: council.status });
    return council;
  } finally {
    for (const b of created) { try { await b.dispose(); } catch { /* best-effort */ } }
  }
}
