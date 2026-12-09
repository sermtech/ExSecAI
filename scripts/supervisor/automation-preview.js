/**
 * PREVIEW RUN: reads real, writes captured.
 *
 * `docs/plans/2026-09-03-automation-authoring-walkthrough.md` section 2.5 calls
 * this "the answer to losing the definition-time graph": choosing code over a
 * JSON document gave up the picture you could draw without running anything, and
 * preview pays that back by running it. The shape it renders is strictly MORE
 * informative than a static graph, because it shows which way the real data went
 * -- which branch port was taken, and which side the executor blocked.
 *
 * The design predates the engine that got built. It describes a `ctx.http` /
 * `ctx.send` / `ctx.task.create` service surface; what exists is
 * `build(caps)` with `{ google, sink, account }`. The RULE survives the change of
 * surface, and the rule is the point:
 *
 *   google READ command   -> executed for real. This is what you are testing.
 *   google WRITE command  -> refused, captured, and a synthetic result returned.
 *   sink                  -> captured. Nothing reaches the filesystem.
 *   notify                -> captured. Nothing reaches the owner's phone.
 *   state.read            -> REAL. A cursor is a read, and reading it is what
 *                            makes the preview take the branch a live run would.
 *   state.write           -> captured. The cursor a live run would advance stays
 *                            where it is, so previewing twice shows the same run
 *                            rather than a second one that thinks it already ran.
 *   file.read / file.list -> REAL, and bounded by the same containment rule the
 *                            live run applies. Reading the owner's real queue
 *                            file is precisely what makes a preview worth running.
 *   file.write            -> captured. Nothing reaches the disk -- which matters
 *                            more here than anywhere else on this list, because
 *                            the file a `write` names is usually the owner's own
 *                            document rather than an app-owned ledger.
 *   table read / lookup   -> REAL, from the automation's own data/ folder. A missing
 *                            table throws exactly as it does live.
 *   table append / upsert -> COMPUTED against the real file and CAPTURED. The call
 *                            returns what a live one would (`created`, the merged
 *                            row) because it is the SAME code; only the lock and
 *                            the write are swapped for the journal. A LATER read in
 *                            the same preview therefore does not see the write.
 *   publish               -> ALWAYS CAPTURED. It registers a site on the owner's
 *                            hub and may start it, and the page a preview would
 *                            publish usually does not exist (an agent step is
 *                            captured). The request is still CHECKED (name, and a
 *                            path inside the automation folder), and the result
 *                            carries ONE placeholder URL on the unresolvable
 *                            `.invalid` domain, marked `preview: true`, so a
 *                            `notify` that reads `urls.0` still runs and says
 *                            plainly that nothing was published.
 *   http GET / HEAD       -> REAL. A read of a host the automation declared
 *                            (`http:<host>`), recorded in `reads`.
 *   http POST/PUT/PATCH/DELETE -> ALWAYS CAPTURED (`http-write:<host>`), and the
 *                            result is the marked synthetic
 *                            `{ preview: true, captured: 'http POST <host>',
 *                            status: null, ok: null, body: null }`. The credential
 *                            is never read for a capture, and never reaches the
 *                            journal for a real GET either: the host scrubs it.
 *   agent                 -> CAPTURED BY DEFAULT, run only when `--agents` opts in
 *                            (`agentImpl`). Unlike google there is no
 *                            read half of an agent session to perform: it costs
 *                            money on its first turn and, at the `full` tier, can
 *                            write to a real working directory.
 *   llm                   -> CAPTURED BY DEFAULT, for the money reason `agent`
 *                            settled, WITH AN OPT-IN. The honest cost of capturing
 *                            it is worse than for anything else on this list: an
 *                            llm answer is usually exactly what a branch keys on,
 *                            so a captured one DECIDES the branch and the shape
 *                            the preview renders is not the shape a live run
 *                            takes. `--llm` runs the calls for real, and the
 *                            render states which mode ran.
 *
 * ---------------------------------------------------------------------------
 * THE ALLOWLIST IS FAIL-CLOSED, AND THAT IS THE WHOLE SAFETY ARGUMENT
 * ---------------------------------------------------------------------------
 *
 * Reads are listed by name and everything else is treated as a write. The
 * inverse -- listing the writes -- fails OPEN: a command added to `google-all`
 * tomorrow, or a typo, would execute against the owner's real account during
 * what the operator was told is a dry run. A preview that performs one write it
 * promised to capture is worse than no preview, because the operator has been
 * told it is safe.
 *
 * So an unknown command is a write. If that is wrong the fix is one line in the
 * list, and the failure mode is a captured call that should have run -- visible,
 * and harmless.
 *
 * ---------------------------------------------------------------------------
 * WHAT PREVIEW CANNOT PROVE
 * ---------------------------------------------------------------------------
 *
 * The walkthrough names this and so does the renderer: a captured write returns
 * a SYNTHETIC result, so any body that reads what a write returned is running
 * against a value it will never see in production. Preview shows the shape and
 * the reads; it does not prove the write path works. The render says so out
 * loud rather than implying a green preview means a working automation.
 */

import {
  agentAction, assertKey, createGoogleCli, enforceDeclaredActions, fileReadAction,
  fileWriteAction, googleAction, llmAction, tableAction,
} from './automation-capabilities.js';
import fs from 'node:fs';
import path from 'node:path';
import { currentNodeKey } from '../automation/src/run/node-context.ts';
import { atomicWriteJson } from '../automation/src/run/run-record.ts';
import { snapshotValue } from '../automation/src/run/node-outputs.ts';
import { createFileStore } from './automation-file.js';
import { createHttp, hostOf, httpAction, isWriteMethod } from './automation-http.js';
import { DEFAULT_LLM_BACKEND, assertChoices } from './automation-llm.js';
import { checkPublishRequest } from './automation-publish.js';
import { createState } from './automation-state.js';
import { createTableStore } from './automation-table.js';

/**
 * `google-all` commands that only READ. Everything not here is a write.
 *
 * Taken from `.pi/skills/google-all/SKILL.md`'s own command list on 2026-09-10,
 * plus `auth-status`, which the skill documents separately.
 *
 * `gmail-download-attachment` is a read OF GOOGLE that writes a local file. It
 * is allowed because the file lands in the run's own workspace and nothing
 * outside the machine changes -- the distinction preview draws is "does the
 * world outside this run see it", not "does any byte get written".
 */
export const PREVIEW_READ_COMMANDS = Object.freeze(new Set([
  'auth-status',
  'calendar-calendars', 'calendar-get', 'calendar-list',
  'docs-get',
  'drive-comments', 'drive-download', 'drive-get', 'drive-list', 'drive-search',
  'gmail-download-attachment', 'gmail-draft-get', 'gmail-drafts-list', 'gmail-labels', 'gmail-read', 'gmail-search', 'gmail-thread',
  'sheets-get', 'sheets-read',
  'tasks-list', 'tasks-lists',
  // The three YouTube reads. Added 2026-09-10 with `playlist-cursor`, which needs
  // `youtube-playlist-items`; the original list was taken from SKILL.md's command
  // table, which does not cover the youtube group. `youtube-playlist-item-remove`
  // is deliberately absent -- it deletes.
  'youtube-playlist-get', 'youtube-playlist-items', 'youtube-playlists',
  // Reads of the local google-all store (no API call, nothing written). store-mail-open
  // (may fetch and cache a body) and store-sync (writes the store) are deliberately absent.
  'store-status', 'store-mail-recent', 'store-mail-find', 'store-agenda', 'store-tasks',
]));

/**
 * What a captured write hands back to the body.
 *
 * Marked rather than empty: a body that logs or branches on this shows
 * `preview: true` in its own output instead of a plausible-looking blank, and a
 * body that crashes on it crashes visibly, which is the honest answer to "does
 * this write path work" -- preview does not know.
 */
function syntheticResult(command) {
  return { preview: true, captured: command, data: null };
}

/**
 * What a CAPTURED `llm.ask` hands back.
 *
 * `ask` is contracted to return a string, so the marker has to be one -- there is
 * no `preview: true` field to hang it on. It therefore says what it is in words,
 * because a body that logs the answer, writes it into a brief or measures its
 * length must show something an operator can recognise as "no model ran" rather
 * than an empty string that reads like a model with nothing to say.
 */
export const PREVIEW_LLM_ANSWER = '(preview: no model was called -- caps.llm was captured)';

/** How much of a model answer the render shows before it says it cut the rest. */
const ANSWER_LINES = 20;

/**
 * `{ node }` when a node's body is running, `{}` outside one -- so an entry made
 * with no node in scope (a test, a hand-built call) keeps exactly its old shape.
 */
const nodeTag = () => {
  const node = currentNodeKey();
  return node === null ? {} : { node };
};

/**
 * Capabilities for a preview run, plus the journal of what happened.
 *
 * @param {object} args
 * @param {string} args.codeRoot
 * @param {string|null} args.account
 * @param {ReadonlySet<string>} [args.declared] - the automation's `uses`
 * @param {string} [args.automationId]
 * @param {string|null} [args.stateFile] - a REAL cursor to read, or null for none
 * @param {string|null} [args.dataRoot] - the root `file` reads from. Null means an
 *   automation that reads a file stops here, loudly, rather than reading the wrong
 *   root by guessing one.
 * @param {Function} [args.spawnFn] - test seam, forwarded to the real CLI
 * @param {Function|null} [args.agentImpl] - a REAL agent runner
 *   (`automation-agent.js#createAgentRunner`). Null (the default) captures every
 *   session. `preview-automation.js` passes one only when `--agents` was given.
 * @param {{backend?: string, ask: Function, choose: Function}|null} [args.llmImpl] -
 *   a REAL model runner. Null (the default) captures every call.
 *   `preview-automation.js` passes one only when `--llm` was given, which is what
 *   makes a preview free unless the operator asked for it not to be.
 * @param {typeof fetch} [args.fetchImpl] - test seam for the real GET reads of the `http` capability
 * @param {string} [args.llmBackend] - the backend a live run would reach, which
 *   is what the `llm:<backend>` declaration is checked against when nothing is
 *   running to report its own name
 * @returns {{ caps: object, journal: object }}
 */
export function createPreviewCapabilities({
  codeRoot, account, declared, automationId, stateFile = null, dataRoot = null, spawnFn,
  llmImpl = null, llmBackend = DEFAULT_LLM_BACKEND, agentImpl = null, fetchImpl,
}) {
  const journal = {
    reads: [], captured: [], writes: [], notifies: [], asks: [], agents: [], stateWrites: [], stateRead: null,
    fileReads: [], fileWrites: [], llmCalls: [], agentRuns: [], tableWrites: [], publishes: [], httpWrites: [],
    // Nodes whose body was REPLACED by a pinned value (`automation-pins.js#applyPins`).
    pinned: [],
  };
  const realGoogle = createGoogleCli({ codeRoot, spawnFn });
  // THE SAME DECLARATION CHECK THE LIVE RUN APPLIES, and before the read/write
  // split rather than after. A preview that quietly allowed an undeclared action
  // would show the operator a run the real one refuses -- which is the opposite
  // of what a dry run is for.
  const declare = (impl, actionFor) => enforceDeclaredActions(
    impl, declared ?? new Set(), automationId ?? '(preview)', actionFor,
  );

  const google = declare(async (command, args) => {
    if (!PREVIEW_READ_COMMANDS.has(command)) {
      journal.captured.push({ command, args: [...args], ...nodeTag() });
      return syntheticResult(command);
    }
    const started = Date.now();
    const result = await realGoogle(command, args);
    journal.reads.push({ command, args: [...args], ms: Date.now() - started, ...nodeTag() });
    return result;
  }, googleAction);

  // NOTHING REACHES THE FILESYSTEM. `createSink`'s exclusive-create is the real
  // at-most-once guarantee and preview must not consume it: writing a key here
  // would make the FIRST live run silently skip the write, because the key is
  // already taken.
  const sink = async (key, summary) => {
    assertKey(key, 'a sink write');
    journal.writes.push({ key, summary, ...nodeTag() });
  };

  // NOTHING REACHES THE OWNER'S PHONE, and for the same reason nothing reaches
  // the sink: the key is what makes a notification at-most-once, and a preview
  // that spent one would silence the first real run. `sent: false` rather than a
  // plausible `true` -- a body branching on the result should see that this
  // preview did not send, because it did not.
  const notify = declare(async (key, text) => {
    assertKey(key, 'a notify');
    journal.notifies.push({ key, text, ...nodeTag() });
    return { sent: false, reason: 'preview', preview: true };
  }, () => 'notify');

  // NOTHING REACHES THE OWNER'S PHONE, and no answer is invented: a body branching
  // on the result sees that nobody was asked.
  const ask = declare(async (key, question, opts = {}) => {
    assertKey(key, 'an ask');
    journal.asks.push({ key, question, choices: opts.choices ?? null, timeoutMinutes: opts.timeoutMinutes ?? null, ...nodeTag() });
    return { answered: false, choice: null, reason: 'preview' };
  }, () => 'ask');

  // AN AGENT IS ALWAYS CAPTURED, NEVER RUN -- and it is the one capability where
  // that is not a judgement call. A preview is meant to be free and harmless; an
  // agent session costs real money on the first turn and, at the `full` tier, can
  // write to a real working directory. There is no "read" half of it to perform,
  // so the read/write split that governs `google` simply does not apply.
  const agent = declare(async (spec, prompt, signal) => {
    if (agentImpl) {
      // REAL, ON REQUEST (`--agents`), and the one place a preview spends money on
      // a whole session. A `full` session can also write outside the preview
      // folder exactly as a live one can, so it is recorded with its tier and the
      // render says so: preview cannot capture what an agent did.
      const session = await agentImpl(spec, prompt, signal);
      journal.agentRuns.push({
        harness: spec?.harness, access: spec?.access, cwd: spec?.cwd ?? null,
        model: spec?.model ?? null, prompt, costUsd: session?.costUsd ?? 0, turns: session?.turns ?? 0,
        ...nodeTag(),
      });
      return session;
    }
    journal.agents.push({
      harness: spec?.harness, access: spec?.access, cwd: spec?.cwd ?? null,
      model: spec?.model ?? null, prompt, ...nodeTag(),
    });
    return { text: '', costUsd: 0, turns: 0, preview: true };
  }, agentAction);

  // READ REAL, WRITE CAPTURED -- the same rule the google allowlist applies. A
  // preview that could not read the cursor would take the FIRST-RUN branch every
  // time, which is the one branch a live automation almost never takes.
  const real = stateFile ? createState({ stateFile }) : null;
  const state = {
    read: declare(async () => {
      const value = real ? await real.read() : {};
      journal.stateRead = value;
      return value;
    }, () => 'state'),
    // Advancing the cursor would make a SECOND preview show a run that believes
    // the first one happened -- and the first one did not happen.
    write: declare(async (value) => { journal.stateWrites.push(value); }, () => 'state'),
  };

  // READ REAL, WRITE CAPTURED -- the same split as `state` and `google`, and the
  // one that makes a preview of a file-driven automation worth running at all: it
  // reads the owner's ACTUAL queue file, so the branch it takes is the branch the
  // live run would take.
  //
  // WITHOUT A ROOT IT REFUSES rather than guessing one. Reading the wrong root
  // would show a confident preview of a file that is not the file.
  const realFiles = dataRoot ? createFileStore({ dataRoot }) : null;
  const needRoot = (method) => {
    throw new Error(
      `this automation called file.${method}(...), but the preview was given no data root to ` +
      'resolve it against. Run it through `node --import tsx/esm scripts/preview-automation.js`, ' +
      'which resolves one, rather than constructing capabilities by hand.',
    );
  };
  const file = {
    read: declare(async (relPath) => {
      if (!realFiles) needRoot('read');
      const content = await realFiles.read(relPath);
      journal.fileReads.push({ path: relPath, kind: 'read', bytes: content.length });
      return content;
    }, fileReadAction),
    list: declare(async (relDir) => {
      if (!realFiles) needRoot('list');
      const names = await realFiles.list(relDir);
      journal.fileReads.push({ path: relDir, kind: 'list', entries: names.length });
      return names;
    }, fileReadAction),
    // NOTHING REACHES THE DISK. More load-bearing here than for the sink: the path
    // a write names is usually a document the OWNER maintains -- his pin queue, a
    // task file -- so a preview that performed one would edit his notes during
    // what he was told was a dry run.
    write: declare(async (relPath, content) => {
      journal.fileWrites.push({ path: relPath, bytes: typeof content === 'string' ? content.length : 0, content });
    }, fileWriteAction),
  };

  // CAPTURED BY DEFAULT, REAL ON REQUEST -- the one capability on this list that
  // gets a switch, and it is here because both answers are wrong on their own.
  // Capturing is right for the reason `agent` is captured: a preview is meant to
  // be free, and a model turn costs money the moment it is made. But a captured
  // answer is not inert the way a captured write is: `choose` picks a graph edge,
  // so capturing it DECIDES the branch, and the run shape the operator is reading
  // is then a shape no live run would produce. `--llm` is the honest way out, and
  // the render names which of the two happened.
  const recordLlm = (record) => { journal.llmCalls.push({ ...record, ...nodeTag() }); };
  // THE BACKEND THE DECLARATION IS CHECKED AGAINST must be the one a live run
  // would reach, or a preview accepts a call the real run refuses. A real runner
  // reports its own validated name; with nothing running, the host's default is
  // what the live path would have used.
  const backendName = llmImpl?.backend ?? llmBackend;
  const llm = {
    ask: declare(async (prompt, opts) => {
      const model = opts?.model ?? null;
      if (!llmImpl) {
        recordLlm({ kind: 'ask', prompt, choices: null, model, real: false, answer: PREVIEW_LLM_ANSWER });
        return PREVIEW_LLM_ANSWER;
      }
      const answer = await llmImpl.ask(prompt, opts);
      recordLlm({ kind: 'ask', prompt, choices: null, model, real: true, answer });
      return answer;
    }, () => llmAction(backendName)),
    choose: declare(async (prompt, choices, opts) => {
      // THE LIVE RULE, IMPORTED RATHER THAN RESTATED. A choice list preview would
      // accept and the runner would refuse is a dry run of something that cannot
      // happen -- and a captured `choose` has to return a member of the list, so
      // a list with no usable member has no honest answer to give.
      assertChoices(choices);
      const model = opts?.model ?? null;
      if (!llmImpl) {
        const choice = choices[0];
        recordLlm({ kind: 'choose', prompt, choices: [...choices], model, real: false, answer: choice });
        return {
          choice,
          why: 'captured: this preview called no model, so the FIRST choice was taken',
          preview: true,
        };
      }
      const result = await llmImpl.choose(prompt, choices, opts);
      recordLlm({ kind: 'choose', prompt, choices: [...choices], model, real: true, answer: result.choice });
      return result;
    }, () => llmAction(backendName)),
  };

  // THE SAME STORE THE LIVE RUN USES, with its write step swapped for the journal.
  // Needs the data root AND an automation name to know whose data/ folder to read;
  // without them a table call stops here, loudly, like `file` does.
  const store = dataRoot && automationId
    ? createTableStore({ dataRoot, automation: automationId, capture: (entry) => { journal.tableWrites.push(entry); } })
    : null;
  const needStore = () => {
    throw new Error(
      'this automation called a table, but the preview was given no data root and automation name to find its ' +
      'data/ folder. Run it through `node --import tsx/esm scripts/preview-automation.js`.',
    );
  };
  const table = Object.fromEntries(['read', 'lookup', 'append', 'upsert'].map((method) => [
    method,
    declare((...args) => (store ?? needStore())[method](...args), tableAction),
  ]));

  // ALWAYS CAPTURED, after the same request check the live publisher makes (minus
  // "does the page exist yet", which a preview cannot know).
  const publish = declare(async (request) => {
    if (!dataRoot || !automationId) needStore();
    const { name } = checkPublishRequest({ dataRoot, automation: automationId, request, mustExist: false });
    journal.publishes.push({ path: request.path, name });
    return { name, urls: [`http://preview.invalid/${name}/`], preview: true };
  }, () => 'publish');

  // READ REAL, WRITE CAPTURED, on the same split the google allowlist draws -- but by
  // METHOD, and fail-closed: only GET and HEAD are reads, everything else is captured.
  // The declaration is checked first, in the live run's own words.
  const realHttp = createHttp({ fetchImpl });
  const http = {
    request: declare(async (request) => {
      const method = String(request.method).toUpperCase();
      if (isWriteMethod(method)) {
        const host = hostOf(request.url);
        journal.httpWrites.push({ method, host, url: request.url, body: request.body ?? null, ...nodeTag() });
        return { preview: true, captured: `http ${method} ${host}`, status: null, ok: null, body: null };
      }
      const started = Date.now();
      const result = await realHttp.request(request);
      journal.reads.push({ command: `http ${method}`, args: [request.url], ms: Date.now() - started, ...nodeTag() });
      return result;
    }, httpAction),
  };

  return { caps: { google, sink, notify, state, file, agent, llm, table, publish, http, ask, account: account ?? null }, journal };
}

/** `blocked` and `skipped` are the nodes a static graph would have drawn solid. */
const NOT_RUN = new Set(['blocked', 'skipped']);

/**
 * Why a node reads the way it does, in the words the run record justifies.
 *
 * A routed failure wins over the outcome name: "this failed and the graph had
 * somewhere to send it" is the fact the reader needs, and the outcome column
 * beside it already says what the node ended as.
 */
function noteFor(outcome, routedTo) {
  if (routedTo) return `routed to an error edge: ${routedTo}`;
  if (outcome === 'blocked') return 'not taken';
  if (outcome === 'skipped') return 'skipped by an operator';
  return '';
}

/**
 * WHICH MODE THE MODEL CALLS RAN IN, said in one line.
 *
 * Not decoration. Everything below this line in the render means something
 * different depending on the answer: with captured calls the branch the run took
 * was chosen by `choices[0]` rather than by a model, and with real ones it is the
 * branch a live run would take and money was spent getting it.
 */
function llmModeLine(llmCalls) {
  const real = llmCalls.filter((l) => l.real).length;
  if (real === llmCalls.length) return 'REAL (--llm): the model was called, and it cost what it cost';
  if (real === 0) return 'CAPTURED (no model ran -- re-run with --llm to make them real)';
  return `${real} REAL, ${llmCalls.length - real} CAPTURED`;
}

/**
 * The run shape, rendered from what actually happened.
 *
 * Declaration order, not settle order, because the reader is holding the source
 * file -- but the settle ORDER is reported separately, since that is the thing
 * the source does not show.
 *
 * @param {object} args
 * @param {{id: string, label: string}} args.definition
 * @param {{outcomes: object, executed: readonly string[], routedFailures: object}} args.run
 * @param {{reads: object[], captured: object[], writes: object[], notifies?: object[], agents?: object[], stateWrites?: object[], stateRead?: object|null, fileReads?: object[], fileWrites?: object[], llmCalls?: object[]}} args.journal
 * @param {{id: string}} args.event
 * @param {string[]} args.nodeOrder - node ids in declaration order
 * @param {number} args.ms
 * @returns {string}
 */
export function renderPreview({ definition, run, journal, event, nodeOrder, ms }) {
  const lines = [];
  const pinnedIds = new Set((journal.pinned ?? []).map((p) => p.node));
  const mark = (outcome) => (NOT_RUN.has(outcome) ? '  ' : '* ');

  lines.push(`${definition.id}  --  ${definition.label}`);
  lines.push(`event ${event.id}   ${(ms / 1000).toFixed(1)}s`);
  lines.push('');
  lines.push('RUN SHAPE   (* ran, blank = the executor never reached it)');
  lines.push('');

  for (const id of nodeOrder) {
    const outcome = run.outcomes[id];
    if (outcome === undefined) continue;
    const note = pinnedIds.has(id) ? 'PINNED: body not run, output is the pinned value' : noteFor(outcome, run.routedFailures[id]);
    lines.push(`  ${mark(outcome)}${id.padEnd(24)}${outcome.padEnd(9)}${note}`);
  }

  lines.push('');
  lines.push(`ORDER   ${run.executed.join(' -> ') || '(nothing ran)'}`);
  lines.push('');

  const fileReads = journal.fileReads ?? [];
  const fileWrites = journal.fileWrites ?? [];
  const tableWrites = journal.tableWrites ?? [];
  const publishes = journal.publishes ?? [];
  const httpWrites = journal.httpWrites ?? [];

  lines.push(`READS PERFORMED   ${journal.reads.length + fileReads.length}`);
  for (const r of journal.reads) {
    lines.push(`    ${r.command} ${r.args.join(' ')}   (${r.ms}ms, real)`);
  }
  // NAMED AS FILES, not folded in with the google commands: an operator scanning a
  // preview needs to see which of his own documents were opened.
  for (const r of fileReads) {
    const size = r.kind === 'list' ? `${r.entries} entr(ies)` : `${r.bytes} bytes`;
    lines.push(`    file ${r.kind} ${r.path}   (${size}, real)`);
  }

  if (journal.stateRead !== null && journal.stateRead !== undefined) {
    lines.push('');
    lines.push(`STATE READ        ${JSON.stringify(journal.stateRead)}`);
  }

  // ITS OWN BLOCK, ABOVE THE WRITES, because the mode it names changes how every
  // line under it should be read. A real call belongs in neither of the two lists
  // this render already has: it is not a read of the owner's data and it is not a
  // write that was withheld.
  const llmCalls = journal.llmCalls ?? [];
  const capturedLlm = llmCalls.filter((l) => !l.real);
  if (llmCalls.length > 0) {
    lines.push('');
    lines.push(`MODEL CALLS       ${llmCalls.length}  -- ${llmModeLine(llmCalls)}`);
    for (const l of llmCalls) {
      const what = l.kind === 'choose' ? `choose  (${l.choices.join(' | ')})` : 'ask';
      lines.push(
        `    ${l.real ? 'asked MODEL' : 'would ASK MODEL'}  ${what}${l.model ? `  [${l.model}]` : ''}`,
      );
      for (const line of String(l.prompt).split('\n').slice(0, 4)) lines.push(`        ${line}`);
      /*
       * THE ANSWER IS SHOWN WHOLE. THE PROMPT IS NOT, AND THE ASYMMETRY IS THE POINT.
       *
       * A prompt is mostly instructions the reader already wrote, so four lines is
       * enough to say WHICH question was asked. The answer is the thing `--llm`
       * exists to show, and it is routinely multi-line -- a list of action items,
       * a set of digest bullets. Printing only its first line meant the four items
       * a template actually extracted were visible nowhere except inside the
       * captured write further down, which is the opposite of what a preview is
       * for. Capped, because a model that ignores its bounds must not flood the
       * terminal, and the cut is ANNOUNCED rather than silent.
       */
      const answer = String(l.answer).split('\n');
      lines.push(`      -> ${answer[0] ?? ''}`);
      for (const line of answer.slice(1, ANSWER_LINES)) lines.push(`         ${line}`);
      if (answer.length > ANSWER_LINES) {
        lines.push(`         ... ${answer.length - ANSWER_LINES} more line(s)`);
      }
    }
  }

  // REAL AGENT SESSIONS get their own block, above the writes, for the reason the
  // model-call block has one: they are neither a read nor a withheld write, they
  // cost money, and a `full` one may have changed real files.
  const agentRuns = journal.agentRuns ?? [];
  if (agentRuns.length > 0) {
    const spent = agentRuns.reduce((sum, a) => sum + a.costUsd, 0);
    lines.push('');
    lines.push(`AGENT SESSIONS   ${agentRuns.length}  -- REAL (--agents): cost $${spent.toFixed(4)}`);
    for (const a of agentRuns) {
      lines.push(`    ran AGENT  ${a.harness} (${a.access}) in ${a.cwd ?? 'the run directory'}  (${a.turns} turn(s), $${a.costUsd.toFixed(4)})`);
      for (const line of String(a.prompt).split('\n').slice(0, 4)) lines.push(`        ${line}`);
    }
    const full = agentRuns.filter((a) => a.access === 'full');
    if (full.length > 0) {
      lines.push(`    WARNING: ${full.length} session(s) ran with FULL ACCESS. A preview cannot capture what an agent did to files or shells; check them.`);
    }
  }

  const notifies = journal.notifies ?? [];
  const asks = journal.asks ?? [];
  const agents = journal.agents ?? [];
  const stateWrites = journal.stateWrites ?? [];
  lines.push('');
  lines.push(
    'WRITES CAPTURED   ' +
    // A CAPTURED model call counts here and a real one does not, for the same
    // reason a captured agent session counts: what it names is something that
    // did not happen.
    `${journal.writes.length + journal.captured.length + notifies.length + asks.length + stateWrites.length
      + agents.length + fileWrites.length + capturedLlm.length + tableWrites.length + publishes.length + httpWrites.length}` +
    '  -- none performed',
  );
  // FIRST IN THE LIST, because it is the one an operator most needs to notice:
  // a captured agent means a whole session did not happen, so everything
  // downstream of it ran against an empty answer.
  for (const a of agents) {
    lines.push(`    would RUN AGENT  ${a.harness} (${a.access}) in ${a.cwd ?? "the run directory"}`);
    for (const line of String(a.prompt).split('\n').slice(0, 4)) lines.push(`                     ${line}`);
  }
  // SECOND, right after the agents, for the same reason: a captured file write is
  // the one entry here that names a document the OWNER keeps, and the first line
  // of what would have replaced it is the fastest way to see whether the rewrite
  // is right.
  for (const w of fileWrites) {
    lines.push(`    would WRITE FILE  ${w.path}  (${w.bytes} bytes)`);
    for (const line of String(w.content ?? '').split('\n').slice(0, 4)) {
      lines.push(`                      ${line}`);
    }
  }
  // A table write names one of the OWNER'S data files; show the row it would leave.
  for (const w of tableWrites) {
    lines.push(`    would ${w.op.toUpperCase()} TABLE  ${w.table}  (${w.tableCreated ? 'creates the table' : 'existing table'}${w.op === 'upsert' ? (w.created ? ', row added' : ', row updated') : ''})`);
    lines.push(`                       ${JSON.stringify(w.row)}`);
  }
  for (const p of publishes) {
    lines.push(`    would PUBLISH  ${p.path}  as "${p.name}" on the local-sites hub (no password; LAN and Tailscale can read it)`);
  }
  // A captured HTTP write names a host outside the machine; the first lines of the body
  // are the fastest way to see whether it would have said the right thing.
  for (const w of httpWrites) {
    lines.push(`    would call  http ${w.method} ${w.host}`);
    for (const line of String(w.body ?? '').split('\n').slice(0, 4)) {
      if (line !== '') lines.push(`                ${line}`);
    }
  }
  for (const c of journal.captured) {
    lines.push(`    would call  ${c.command} ${c.args.join(' ')}`);
  }
  for (const w of journal.writes) {
    lines.push(`    would write ${w.key}`);
    lines.push(`                ${JSON.stringify(w.summary)}`);
  }
  // NAMED SEPARATELY from a sink write, because it is the one that leaves the
  // machine. An operator scanning a preview should be able to see, in one place,
  // exactly what the owner's phone would have received.
  for (const n of notifies) {
    lines.push(`    would SEND  ${n.key}`);
    for (const line of String(n.text).split('\n')) lines.push(`                ${line}`);
  }
  for (const a of asks) {
    const choices = a.choices ? a.choices.map((c) => c.label).join(' / ') : 'Approve / Deny';
    lines.push(`    would ASK  ${a.key}  [${choices}]  (preview answers: not answered)`);
    for (const line of String(a.question).split('\n')) lines.push(`                ${line}`);
  }
  for (const s of stateWrites) {
    lines.push(`    would set state  ${JSON.stringify(s)}`);
  }

  if (journal.captured.length > 0 || agents.length > 0 || fileWrites.length > 0
      || capturedLlm.length > 0 || tableWrites.length > 0 || publishes.length > 0 || httpWrites.length > 0) {
    lines.push('');
    lines.push('NOTE  A captured call returned a SYNTHETIC result, so anything downstream');
    lines.push('      of it ran against a value it will never see live. Preview shows the');
    lines.push('      shape and the reads; it does not prove a write path works.');
    if (agents.length > 0) {
      lines.push('      An AGENT is captured unless --agents is given -- a session costs money on');
      lines.push('      its first turn and can write to a real directory, so there is no read half.');
    }
    // SAID SEPARATELY AND SAID HARDER, because this one invalidates the block at
    // the top of the page rather than one line in it. A captured `choose` picked
    // `choices[0]`, and a branch downstream of it went whichever way that sent it.
    if (capturedLlm.length > 0) {
      lines.push('      A captured MODEL CALL is worse than the rest of this list. An llm answer');
      lines.push('      is usually what a branch keys on, so the RUN SHAPE above is');
      lines.push('      not the branch a live run would take -- re-run with --llm for real calls.');
    }
  }

  return lines.join('\n');
}

/** The journal file, beside `run-record.json` and `node-outputs.json`. */
export const PREVIEW_JOURNAL_FILE = 'journal.json';

/**
 * WHAT THE PREVIEW WOULD HAVE SENT, kept after the process exits.
 *
 * The rendered prompts exist only in the in-memory journal (a node's config holds
 * the TEMPLATE), so the node view had nothing to show for "what would this node
 * send". Every entry carries the `node` key that made it (`node-context.ts`).
 * Bounded by `snapshotValue`, the same cut node-outputs.json uses, so a huge
 * prompt is clipped with a visible `[truncated N chars]` marker rather than
 * silently. Preview runs only: live runs are not captured.
 *
 * @param {string} recordDir
 * @param {string} runId
 * @param {object} journal
 */
export function writePreviewJournal(recordDir, runId, journal) {
  fs.mkdirSync(recordDir, { recursive: true });
  atomicWriteJson(path.join(recordDir, PREVIEW_JOURNAL_FILE), { runId, journal: snapshotValue(journal) });
}
