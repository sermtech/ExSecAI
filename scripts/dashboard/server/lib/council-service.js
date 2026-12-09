/**
 * council-service.js -- lifecycle + CRUD for councils. Runs each council
 * IN-PROCESS (no fork): one EventEmitter per running council in a Map, which SSE
 * subscribes to. All heavy collaborators (engine, SDK init, seat backends,
 * verdict synth, AI suggest) are injectable so the orchestration is unit-tested
 * with fakes.
 */
import { EventEmitter } from 'node:events';
import fs from 'fs';
import path from 'path';
import * as store from './council/council-store.js';
import { instantiateTemplate, listTemplates as builtinTemplates } from './council/council-templates.js';
import { normalizeConfig, archetypesToPanel } from './council/council-builder.js';
import { createSeatBackend, initCouncilSdk } from './council/council-sessions.js';
import { runCouncil } from './council/council-engine.js';
import { synthesizeVerdict } from './council/council-verdict.js';
import { formatVerdictRecord } from './council/council-export.js';
import { CouncilError } from './council/council-errors.js';
import { buildAgentContextPrefix, workspaceMapForDir } from './agent-context.js';
import { AiExpandService } from './ai-expand-service.js';
import { statsLog, updateDailyCost } from '../../../core/cost-tracking.js';
import { ensureDir } from '../../../core/file-ops.js';
import { emitWorkerFinished } from './worker-events.js';

export class CouncilService {
  /**
   * @param {string} projectRoot
   * @param {object} [deps] injectable collaborators (tests)
   */
  constructor(projectRoot, deps = {}) {
    this.projectRoot = projectRoot;
    // Shared cost ledger location (MEMORY/events.jsonl + daily_cost.json), so a
    // finished council feeds the daily budget + Analytics page.
    this.memoryDir = deps.memoryDir || path.join(projectRoot, 'MEMORY');
    /** @type {Map<string,{emitter:EventEmitter, commands:object[], council:object}>} */
    this._runs = new Map();
    this._deps = {
      store,
      runCouncil,
      initSdk: initCouncilSdk,
      createSeatBackend,
      synthesizeVerdict,
      // The SAME context seam the workspace agent and delegated threads use.
      // Injected so the brief assembly is unit-testable without touching disk.
      buildContextPrefix: buildAgentContextPrefix,
      statsLog,
      updateDailyCost,
      expand: (type, prompt, ctx) => new AiExpandService(projectRoot).expand(type, prompt, ctx),
      ...deps,
    };
  }

  /**
   * Fail fast on a council whose attached workspace is gone: a missing directory
   * would otherwise silently root every seat's tools at the data root, which is
   * exactly the confusion the attachment exists to remove. Unattached councils
   * (workspaceDir null) skip this entirely.
   */
  _assertWorkspace(council) {
    const dir = council.workspaceDir;
    if (!dir) return;
    let stat;
    try { stat = fs.statSync(dir); } catch { stat = null; }
    if (!stat || !stat.isDirectory()) {
      throw new CouncilError(`The council's workspace directory does not exist: ${dir}`, 400);
    }
  }

  _folderOr404(id) {
    const folder = this._deps.store.resolveFolder(this.projectRoot, id);
    if (!folder) throw new CouncilError('Council not found', 404);
    return folder;
  }

  list() {
    return this._deps.store.listCouncils(this.projectRoot);
  }

  /**
   * `list()` without blocking the event loop (2026-10-07): the `councils` topic
   * and GET /api/councils. `list()` stays for council-scheduler.js, which
   * iterates it synchronously on start and on change, not per request.
   */
  listAsync() {
    return this._deps.store.listCouncilsAsync(this.projectRoot);
  }

  get(id) {
    const folder = this._folderOr404(id);
    const council = this._deps.store.loadCouncil(this.projectRoot, folder);
    if (!council) throw new CouncilError('Council not found', 404);
    council.running = this._runs.has(id);
    return council;
  }

  create({ name, question, brief, template, panel, workflow, rounds, workspaceDir } = {}) {
    let base = {};
    if (template) base = instantiateTemplate(template); // throws on unknown
    const merged = {
      name: name || base.name || 'Untitled council',
      question: question || name || base.name,
      brief: brief ?? null,
      panel: (panel && panel.length ? panel : base.panel) || [],
      workflow: workflow || base.workflow || 'full',
      rounds: rounds || base.rounds || 3,
      // Optional: absent leaves the council unattached (the normal case).
      workspaceDir: workspaceDir ?? null,
    };
    if (!merged.panel.length) throw new CouncilError('A council needs at least one panelist', 400);
    return this._deps.store.createCouncil(this.projectRoot, merged);
  }

  createFromConfig(config) {
    const clean = normalizeConfig(config); // throws 400 on bad shape
    return this._deps.store.createCouncil(this.projectRoot, clean);
  }

  /**
   * Edit a council's definition. Allowed only when NOT running (each seat is a
   * live session bound at Start). Merges a whitelist of fields and re-saves; the
   * store normalizes (keeps existing seat ids, coerces enums) and never touches
   * messages.jsonl, so the transcript + verdict survive.
   */
  update(id, patch = {}) {
    const folder = this._folderOr404(id);
    if (this._runs.has(id)) throw new CouncilError('Cannot edit a running council', 409);
    const council = this._deps.store.loadCouncil(this.projectRoot, folder);
    if (!council) throw new CouncilError('Council not found', 404);
    // 'backend' + 'model' are the council-level cascade tier (null = inherit).
    // They are edit-only-while-idle like every other field: the engine calls
    // saveCouncil after every turn to persist the cost watermark, so a mid-run
    // edit would be clobbered (a real lost-write race) -- hence the 409 above.
    for (const key of ['name', 'question', 'brief', 'panel', 'workflow', 'rounds', 'defaultMode', 'schedule', 'backend', 'model', 'workspaceDir']) {
      if (patch[key] !== undefined) council[key] = patch[key];
    }
    // Fail fast: an edit may not strand the council with an empty panel (it would
    // then fail every start with 400). Mirrors the create-time guard.
    if (!Array.isArray(council.panel) || !council.panel.length) {
      throw new CouncilError('A council needs at least one panelist', 400);
    }
    this._deps.store.saveCouncil(this.projectRoot, folder, council);
    // Re-read through get() so the caller sees the store-normalized council
    // (coerced enums, seat ids, attached transcript). Not running -> running:false.
    return this.get(id);
  }

  delete(id) {
    const folder = this._folderOr404(id);
    if (this._runs.has(id)) this.stop(id);
    this._deps.store.deleteCouncil(this.projectRoot, folder);
    return { ok: true };
  }

  start(id) {
    if (this._runs.has(id)) throw new CouncilError('Council is already running', 409);
    const folder = this._folderOr404(id);
    const council = this._deps.store.loadCouncil(this.projectRoot, folder);
    if (!council) throw new CouncilError('Council not found', 404);
    if (!council.panel.length) throw new CouncilError('Council has no panelists', 400);
    // BEFORE anything is created or reset: an attached workspace must exist.
    this._assertWorkspace(council);
    // Reset for a fresh deliberation: clear the prior transcript + verdict so an
    // edited or re-run council never mixes old and new messages.
    this._deps.store.clearMessages(this.projectRoot, folder);
    council.messages = [];
    council.verdict = null;
    // Fresh deliberation starts a fresh cost tally + ledger watermark
    // (continueRun keeps both, so a continued run logs only its delta).
    council.cost = null;
    council.costLogged = null;
    const run = { emitter: new EventEmitter(), commands: [], council };
    run.emitter.setMaxListeners(0);
    this._runs.set(id, run);
    council.status = 'running';
    council.currentRound = 0;
    this._deps.store.saveCouncil(this.projectRoot, folder, council);
    // fire-and-forget; lifecycle events flow over run.emitter
    this._startRun(id, folder, council, run);
    return { id, status: 'running' };
  }

  /**
   * Continue a finished council: append an optional steer, then run N more
   * round-robin rounds from where it stopped (the engine re-injects the existing
   * transcript, so fresh seat sessions pick up). Not allowed while running or when
   * the council has never produced a transcript.
   */
  continueRun(id, { message, rounds } = {}) {
    if (this._runs.has(id)) throw new CouncilError('Council is already running', 409);
    const folder = this._folderOr404(id);
    const council = this._deps.store.loadCouncil(this.projectRoot, folder);
    if (!council) throw new CouncilError('Council not found', 404);
    if (!council.panel.length) throw new CouncilError('Council has no panelists', 400);
    if (!council.messages.length) throw new CouncilError('Nothing to continue -- start the council first', 409);
    this._assertWorkspace(council);
    const extra = Number.isFinite(rounds) && rounds > 0 ? Math.min(rounds, 12) : 2;
    const startRound = (council.currentRound || 0) + 1;
    if (message && String(message).trim()) {
      this._deps.store.appendMessage(this.projectRoot, folder, { speaker: 'user', label: 'You', round: startRound, content: String(message).trim() });
    }
    const run = { emitter: new EventEmitter(), commands: [], council };
    run.emitter.setMaxListeners(0);
    this._runs.set(id, run);
    council.status = 'running';
    council.verdict = null;
    this._deps.store.saveCouncil(this.projectRoot, folder, council);
    this._startRun(id, folder, council, run, { startRound, rounds: extra });
    return { id, status: 'running' };
  }

  /**
   * The council the ENGINE runs. Unattached (the common case): the stored
   * council itself, so the brief every seat sees is byte-equal to what is on
   * disk. Attached: a COPY whose brief carries the workspace context block in
   * front of it -- run-time injection only, which is why the copy exists (the
   * engine saves the object it is given after every turn, and the prefix must
   * never reach council.json).
   * @returns {Promise<object>} the stored council, or a prefixed copy of it
   */
  async _engineCouncil(council) {
    if (!council.workspaceDir) return council;
    // The [Workspaces] block when the attached folder is a registered workspace ('' otherwise).
    const prefix = workspaceMapForDir(this.projectRoot, council.workspaceDir) + await this._deps.buildContextPrefix(
      council.workspaceDir, 'minimal', council.question || '',
    );
    if (!prefix) return council;
    return { ...council, brief: prefix + (council.brief ?? '') };
  }

  async _startRun(id, folder, council, run, resumeOpts) {
    const emit = (type, data) => run.emitter.emit('event', { type, data });
    try {
      const sdk = await this._deps.initSdk(this.projectRoot);
      const resume = resumeOpts
        ? { transcript: this._deps.store.readMessages(this.projectRoot, folder), startRound: resumeOpts.startRound, rounds: resumeOpts.rounds }
        : undefined;
      await this._deps.runCouncil({
        council: await this._engineCouncil(council),
        emit,
        getCommands: () => run.commands.splice(0),
        // The council rides along so a seat with a null backend/model inherits
        // the council-level value (seat -> council -> global default).
        createSeatBackend: (seat) => this._deps.createSeatBackend(seat, { projectRoot: this.projectRoot, sdk, council }),
        appendMessage: (msg) => this._deps.store.appendMessage(this.projectRoot, folder, msg),
        // When the engine holds a context-prefixed COPY, fold its mutations
        // (status, round, cost, verdict) back onto the stored council and keep
        // the stored brief -- the injected prefix is never persisted.
        saveCouncil: (c) => {
          if (c !== council) Object.assign(council, c, { brief: council.brief });
          this._deps.store.saveCouncil(this.projectRoot, folder, council);
        },
        synthesizeVerdict: (c, transcript) => this._deps.synthesizeVerdict(this.projectRoot, c, transcript),
        resume,
      });
      // The run mutated council.cost (usage-accumulator totals). Feed the daily
      // budget + Analytics stats once per run (watermarked -- a continued run
      // logs only its delta). Verdict-synthesis usage is NOT captured
      // (synthesizeVerdict does not expose usage today -- skipped). The engine
      // resolves even on seat failures (status 'failed'), so spend is logged
      // for failed runs here too.
      this._logCouncilCost(folder, council, council.status === 'failed' ? 'failed' : 'completed');
    } catch (err) {
      council.status = 'failed';
      // Real tokens may have been burned before the throw; log the unlogged
      // remainder. _logCouncilCost is fail-soft internally, so a ledger error
      // cannot mask the original failure being handled below.
      this._logCouncilCost(folder, council, 'failed');
      try { this._deps.store.saveCouncil(this.projectRoot, folder, council); } catch { /* best-effort */ }
      emit('error', { error: err.message });
      emit('council_end', { status: 'failed' });
    } finally {
      this._runs.delete(id);
      if (['complete', 'stopped', 'failed'].includes(council.status)) {
        emitWorkerFinished({
          kind: 'council', name: String(council.question || council.name || id).replace(/\s+/g, ' ').trim().slice(0, 80) || id,
          handle: `council/${id}`, status: council.status, detail: '',
        });
      }
      run.emitter.emit('done');
    }
  }

  /**
   * Log a run's not-yet-logged spend into the shared cost ledger: a stats event
   * (Analytics aggregates type:'stats' with tokens) + a daily-budget bump.
   *
   * WATERMARK: council.cost is cumulative and continueRun keeps it, so logging
   * the total after every run would double-count the prior runs' spend.
   * council.costLogged persists what was already logged; only the delta above it
   * is written, then the watermark is saved. Skips only when NOTHING new
   * accrued (USD and tokens): zero-cost (free) models still log token deltas.
   * Fail-soft: a ledger error must not crash the run's finally/stream_end path
   * (or mask the original failure on the catch path).
   */
  _logCouncilCost(folder, council, status) {
    const total = council?.cost?.total;
    if (!total || !total.turns) return;
    const logged = council.costLogged || { input: 0, output: 0, totalUsd: 0 };
    const deltaUsd = total.totalUsd - (logged.totalUsd || 0);
    const deltaIn = total.input - (logged.input || 0);
    const deltaOut = total.output - (logged.output || 0);
    if (deltaUsd <= 0 && deltaIn <= 0 && deltaOut <= 0) return;
    try {
      ensureDir(this.memoryDir); // production MEMORY/ exists; guard fresh roots
      this._deps.statsLog(
        { tokens: { input: Math.max(0, deltaIn), output: Math.max(0, deltaOut) },
          cost: Math.max(0, deltaUsd) },
        `council:${council.id}`, this.memoryDir, status);
      if (deltaUsd > 0) this._deps.updateDailyCost(deltaUsd, this.memoryDir).catch(() => {});
      council.costLogged = { input: total.input, output: total.output, totalUsd: total.totalUsd };
      this._deps.store.saveCouncil(this.projectRoot, folder, council);
    } catch (err) {
      console.warn('[CouncilService] cost log failed for', council.id, '-', err.message);
    }
  }

  /**
   * Append the council's verdict to MEMORY/knowledge/council-verdicts.md.
   * Idempotent-by-append: each call adds a dated block (a re-run council has a
   * new verdict worth keeping). Throws 409 when there is nothing to export.
   */
  exportVerdict(id) {
    const folder = this._folderOr404(id);
    const council = this._deps.store.loadCouncil(this.projectRoot, folder);
    if (!council?.verdict?.markdown) throw new CouncilError('Council has no verdict to export', 409);
    const record = formatVerdictRecord(council);
    const dir = path.join(this.projectRoot, 'MEMORY', 'knowledge');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'council-verdicts.md');
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, '# Council Verdicts\n\nDurable record of panel decisions. Appended by the dashboard.\n\n');
    }
    fs.appendFileSync(file, record + '\n');
    return { file, name: council.name };
  }

  stop(id) {
    const run = this._runs.get(id);
    if (!run) return { id, status: 'idle' };
    run.commands.push({ type: 'stop' });
    return { id, status: 'stopping' };
  }

  inject(id, content, sender) {
    const run = this._runs.get(id);
    if (!run) throw new CouncilError('Council is not running', 409);
    if (!content || !String(content).trim()) throw new CouncilError('Inject content is required', 400);
    run.commands.push({ type: 'inject', content: String(content), sender });
    return { ok: true };
  }

  isRunning(id) {
    return this._runs.has(id);
  }

  /**
   * Subscribe to a council's live event stream. Immediately replays the
   * finalized transcript, then forwards live events while it runs.
   * @returns {() => void} unsubscribe
   */
  subscribe(id, handler) {
    const folder = this._deps.store.resolveFolder(this.projectRoot, id);
    const messages = folder ? this._deps.store.readMessages(this.projectRoot, folder) : [];
    handler({ type: 'replay', data: { messages, running: this._runs.has(id) } });
    const run = this._runs.get(id);
    if (!run) return () => {};
    const listener = (evt) => handler(evt);
    const onDone = () => handler({ type: 'stream_end', data: {} });
    run.emitter.on('event', listener);
    run.emitter.once('done', onDone);
    return () => { run.emitter.off('event', listener); run.emitter.off('done', onDone); };
  }

  async suggestPanel(question) {
    if (!question || !String(question).trim()) throw new CouncilError('A question is required', 400);
    const { result } = await this._deps.expand('suggest-archetypes', String(question));
    return archetypesToPanel(result);
  }

  saveAsTemplate(id, name) {
    if (!name || !String(name).trim()) throw new CouncilError('A template name is required', 400);
    const council = this.get(id);
    const tpl = {
      id: `user-${Date.now().toString(36)}`,
      name: String(name).trim(),
      kind: 'user',
      description: council.question || '',
      workflow: council.workflow,
      rounds: council.rounds,
      panel: council.panel.map((s) => ({
        label: s.label, persona: s.persona, instructions: s.instructions,
        backend: s.backend, model: s.model, tools: s.tools, temperature: s.temperature,
      })),
    };
    const file = path.join(this.projectRoot, 'CONFIG', 'council-templates.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const arr = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
    arr.push(tpl);
    fs.writeFileSync(file, JSON.stringify(arr, null, 2));
    return tpl;
  }

  templates() {
    const builtins = builtinTemplates();
    const file = path.join(this.projectRoot, 'CONFIG', 'council-templates.json');
    let user = [];
    try { if (fs.existsSync(file)) user = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { user = []; }
    return [...builtins, ...user];
  }
}
