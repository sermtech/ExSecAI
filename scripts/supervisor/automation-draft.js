/**
 * automation-draft.js -- the agent co-builder: turn a description into a DRAFT
 * `graph.json`, validated exactly as a canvas save is, and never written here.
 *
 * Contract: docs/plans/2026-09-28-visual-automation-builder-phase6-spec.md.
 *
 * ONE MODEL TURN, NOT AN AGENT SESSION. The drafter needs no filesystem and no
 * shell: its whole input is text this module reads FROM FILES (the node catalog,
 * the graph schema, the automation's current graph and file list, two shipped
 * templates) and its whole output is one JSON document. A tool-using session
 * would add a shell to a step that needs none. The model call is `ask`, which the
 * CLI binds to the host's `createLlmRunner` so the cost is banked like every other
 * call; this module never imports the runner, which is what makes it testable
 * with a scripted fake and no model.
 *
 * THE LOOP (at most three model turns):
 *   1. ask. Parse the JSON and `parseGraphFile` it. A failure gets ONE quoted
 *      retry (the `model-answer.ts#askForJson` rule: ask, parse, validate, retry
 *      once with the problems and the rejected answer quoted, then stop). A second
 *      failure returns `{document: null, valid: false, problems}`.
 *   2. The LOAD CHECK -- the very child process a canvas save runs
 *      (`check-automation-bodies.js --graph=<candidate>` on a throwaway copy). A
 *      failed check gets ONE repair turn quoting the problems.
 *   3. Whatever is left after that is RETURNED, not repaired further: `problems`
 *      non-empty and `valid: false`, with the best draft so the owner can fix it
 *      on the canvas.
 *
 * THE ANSWER FORMAT (2026-09-29): `{ "graph": <graph.json>, "when": <suggestion> }`.
 * A BARE graph is refused (with the one quoted retry) rather than accepted: two
 * accepted formats would make the retry rule and the quoted repair prompts
 * ambiguous, and a refusal costs one turn only when a model ignores the prompt.
 * `when` is a SUGGESTION for the arming task, validated by the scheduler's and
 * the trigger daemon's own parsers (`validateWhen`); an invalid one is dropped
 * with `whenProblem` set and never makes the graph invalid. The result also
 * carries `effectiveUses` -- declared + derived, from the loader's own
 * `effectiveUses` -- so the review can show what the draft may do BEFORE Save.
 *
 * NOTHING HERE WRITES the automation. `--write` in the CLI is the only writer and
 * it refuses unless `problems` is empty.
 */

import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

import { atomicWrite } from '../core/file-ops.js';
import { parseScheduleString } from '../core/schedule-parser.js';
import { parseTriggerConfig } from '../core/trigger-parser.js';
import { resolveAutomationForms } from '../core/automation-paths.js';
import { parseGraphFile, serialiseGraphFile } from '../automation/src/graph/graph-file.ts';
import { parseJsonAnswer } from '../automation/src/nodes/json-answer.ts';
import { effectiveUses } from './automation-module.js';
import { DEFAULT_LLM_BACKEND } from './automation-llm.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CODE_ROOT = path.resolve(HERE, '..', '..');

/** The shipped templates shown to the model as worked examples. */
export const EXAMPLE_TEMPLATES = Object.freeze(['inbox-triage', 'meeting-prep']);

/** The authored-file folders whose names the drafter is told about. */
const AUTHORED_DIRS = ['rules', 'templates', 'data'];

/** A rejected graph is quoted back whole -- a repair that cannot see the answer cannot fix it. */
const QUOTE_CHARS = 60_000;

/** How long the load check may take. Measured ~2s; a hang is a refusal, not a wait. */
const CHECK_TIMEOUT_MS = 120_000;

function readRequired(file, what) {
  if (!fs.existsSync(file)) throw new Error(`the drafter needs ${what} at ${file}, and it is missing`);
  return fs.readFileSync(file, 'utf8');
}

/** Files under rules/, templates/, data/ of the automation, relative to its folder. */
function authoredFileList(forms) {
  if (!forms.hasSplit) return [];
  const out = [];
  const walk = (abs, rel) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const childRel = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(path.join(abs, e.name), childRel);
      else out.push(childRel);
    }
  };
  for (const dir of AUTHORED_DIRS) {
    const abs = path.join(forms.splitDir, dir);
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) walk(abs, dir);
  }
  return out.sort();
}

/**
 * The whole prompt, built from FILES: nothing the model is shown about the
 * engine is typed in here, so it cannot drift from the engine.
 *
 * @param {{codeRoot?: string, dataRoot: string, name: string, description: string}} args
 * @returns {string}
 */
export function buildDraftPrompt({ codeRoot = DEFAULT_CODE_ROOT, dataRoot, name, description }) {
  if (typeof description !== 'string' || description.trim() === '') {
    throw new Error('a description is required: say what the automation should do');
  }
  const forms = resolveAutomationForms(dataRoot, name);
  if (forms.hasModule) {
    throw new Error(`"${name}" is a module automation (TypeScript); only a split automation (graph.json) can be drafted`);
  }
  if (!forms.hasSplit) {
    throw new Error(`automation "${name}" does not exist. Create it blank first, then draft into it`);
  }

  const schemaDir = path.join(codeRoot, 'scripts', 'automation', 'schema');
  const catalog = JSON.stringify(JSON.parse(readRequired(path.join(schemaDir, 'node-catalog.json'), 'the node catalog')));
  const schema = JSON.stringify(JSON.parse(readRequired(path.join(schemaDir, 'automation-graph.schema.json'), 'the graph schema')));
  const examples = EXAMPLE_TEMPLATES.map((t) => {
    const file = path.join(codeRoot, 'scripts', 'automation', 'src', 'automations', t, 'graph.json');
    return `--- example: ${t} ---\n${readRequired(file, `the shipped example "${t}"`).trim()}`;
  }).join('\n\n');

  const current = fs.readFileSync(forms.graphFile, 'utf8').trim();
  const files = authoredFileList(forms);

  return `You are the drafting assistant for the ExSecAI automation engine. You turn the owner's description into ONE graph.json document for the automation named "${name}". You do not run anything, save anything or arm anything: the owner reviews your draft on a canvas, edits it, saves it and approves its plan himself.

OUTPUT: ONLY one JSON object, no commentary, of this exact shape:
{ "graph": <the graph.json document>, "when": <how to start it> }
where "when" is exactly one of:
  {"kind":"schedule","schedule":"<a schedule string>"}   e.g. "daily at 9:00", "every 2 hours", "weekly on friday at 6:00 PM"
  {"kind":"email","poll":"5m","match":"<a Gmail search query, or CHANGE-ME if the description does not say>"}
  {"kind":"manual"}   (it only runs when the owner starts it)
"when" is a suggestion the owner may add as a paused trigger; it is never armed for him. In "graph", "id" must be exactly "${name}". Give it a human "label". Leave "uses" as [] (typed nodes declare their own outward actions; the host derives them). Every node needs a unique "id" (letters, digits, dot, dash, underscore).

HARD RULES
1. Use ONLY node types, settings, condition operators, reference roots, filters and library functions that appear in the NODE CATALOG below. Every setting marked required must be present. A setting not listed for a type is refused.
2. References: a node's text settings may hold {{ ... }} references made of a dotted path and optional filters ({{ node.field | filter }}). Roots are the catalog's referenceRoots, or the id of an ANCESTOR node (one that runs earlier on every path to this node). Never reference a node that is not an ancestor.
3. Paths starting with "/" (as in {{ file "/MEMORY/x.md" }}) read from the data root and are READ-ONLY; you cannot write there. Files the automation owns live under its own folder (rules/, templates/, data/) and are referenced without a leading slash. Anything that looks like a secret or credential file is refused: never read one.
4. DRAFT ONLY. Never use a Gmail send (google command gmail-send) unless the owner's description explicitly asks to send; when it does, put a "note" node beside it saying the owner asked for a real send. When the description says "reply", "answer" or "write back", draft it (gmail-draft) and tell the owner.
5. NEVER INVENT IDS OR FACTS. Where the description lacks a value you cannot know (a calendar id, a folder id, a sheet id, a keyword list, an address), do not make one up. Put it in a "set" node as a value beginning with CHANGE-ME- (for example "CHANGE-ME-CALENDAR-ID") and follow it with a "guard" node that refuses to continue while the value still contains CHANGE-ME, exactly as the examples do. Only use file names from EXISTING FILES; if the description needs a file that does not exist, say so in a "note" node instead of referencing it.
6. The trigger node has no settings: how and when the automation starts is an arming task the owner adds later (your "when" suggestion). Keep the trigger node's "label" SHORT, a few words, for example "Every Friday 6 PM" or "New email, every 5 min"; never a sentence. Any longer explanation goes in a "note" node, not in the label. Decide which KIND of start it is, because the graph depends on it: "check/watch my email every N minutes" is an EMAIL trigger (armed as Trigger: email with Trigger Poll: Nm), so use "when" kind "email", and its new messages arrive as {{ trigger.messages }}. Any other schedule (daily, weekly, every N hours, a date rule) has NO trigger payload: use "when" kind "schedule", and the graph must fetch its own data (for example a google gmail-search node) and must never reference {{ trigger.messages }}.
7. Keep it small: the fewest nodes that do what was asked. Every non-trigger node must be reachable from the trigger.

NODE CATALOG (types with settings, shared library functions, condition operators, reference roots, filters):
${catalog}

GRAPH JSON SCHEMA (structure of the document you output):
${schema}

EXISTING FILES in this automation (rules/, templates/, data/):
${files.length === 0 ? '(none)' : files.map((f) => `- ${f}`).join('\n')}

CURRENT graph.json of this automation (replace it wholesale; keep what the description does not change):
${current}

WORKED EXAMPLES (shipped, validated graphs):
${examples}

THE OWNER'S DESCRIPTION:
${description.trim()}

Now output the {"graph", "when"} JSON object for "${name}".`;
}

/** One problem in the shape the canvas save also returns. */
const problem = (kind, message, line = null, column = null) => ({ kind, line, column, message });

/** A poll longer than this is refused: the When panel promises an hour at most. */
const MAX_POLL_MS = 60 * 60 * 1000;
const WHEN_VALUE_MAX = 1000;
/** Validation-only account: the drafter cannot know the owner's Gmail, and the trigger parser insists on one. */
const PLACEHOLDER_ACCOUNT = 'draft@example.invalid';
const hasControl = (v) => /[\u0000-\u001f\u007f]/.test(v);

/**
 * Validate the model's `when` suggestion with the parsers the scheduler and the
 * trigger daemon will apply to the arming task: `parseScheduleString`, and
 * `parseTriggerConfig` on the very task text the suggestion would become. Extra
 * keys are dropped. Nothing is corrected or guessed: an invalid suggestion is
 * `{when: null, problem}`. A missing one is `{when: null, problem: null}` -- there
 * is simply nothing to offer.
 *
 * @param {unknown} raw
 * @returns {{when: object|null, problem: string|null}}
 */
export function validateWhen(raw) {
  if (raw === undefined || raw === null) return { when: null, problem: null };
  const drop = (why) => ({ when: null, problem: `the trigger suggestion was dropped: ${why}` });
  if (typeof raw !== 'object' || Array.isArray(raw)) return drop('it is not an object');
  const oneLine = (v) => typeof v === 'string' && v.trim() !== '' && v.length <= WHEN_VALUE_MAX && !hasControl(v);

  if (raw.kind === 'manual') return { when: { kind: 'manual' }, problem: null };
  if (raw.kind === 'schedule') {
    if (!oneLine(raw.schedule)) return drop('"schedule" must be a non-empty single-line string');
    const schedule = raw.schedule.trim();
    if (parseScheduleString(schedule) === null) return drop(`"${schedule}" is not a schedule the scheduler understands`);
    return { when: { kind: 'schedule', schedule }, problem: null };
  }
  if (raw.kind === 'email') {
    if (!oneLine(raw.poll)) return drop('"poll" must be a non-empty single-line string such as "5m"');
    if (!oneLine(raw.match)) return drop('"match" must be a non-empty single-line Gmail query (or CHANGE-ME)');
    const poll = raw.poll.trim();
    const match = raw.match.trim();
    try {
      const config = parseTriggerConfig(`Trigger: email\nTrigger Account: ${PLACEHOLDER_ACCOUNT}\nTrigger Match: ${match}\nTrigger Poll: ${poll}\n`);
      if (config === null || config.pollMs > MAX_POLL_MS) return drop(`poll "${poll}" is longer than one hour`);
    } catch (err) {
      return drop(err.message);
    }
    return { when: { kind: 'email', poll, match }, problem: null };
  }
  return drop(`kind "${String(raw.kind)}" is not one of schedule, email, manual`);
}

/**
 * Parse a model answer into `{graph, when}`, or say why it is not one.
 * `parseGraphFile` is the schema check: the same parser a save and a load use.
 *
 * @returns {{document: object|null, when: object|null, whenProblem: string|null, problems: object[]}}
 */
function readAnswer(text, name) {
  const fail = (problems) => ({ document: null, when: null, whenProblem: null, problems });
  let answer;
  try {
    answer = parseJsonAnswer(text);
  } catch (err) {
    return fail([problem('json', err.message)]);
  }
  const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!isObject(answer) || !isObject(answer.graph)) {
    const bare = isObject(answer) && Array.isArray(answer.nodes);
    return fail([problem('schema', bare
      ? 'the answer is a bare graph: wrap it as {"graph": <graph.json>, "when": <how to start it>}'
      : 'the answer must be {"graph": <graph.json>, "when": <how to start it>}')]);
  }
  try {
    const parsed = parseGraphFile(answer.graph, `the drafted graph for "${name}"`);
    // Normalised exactly as a canvas save would write it, so the client loads
    // what a Save would put on disk and nothing about the model's spelling.
    const { when, problem: whenProblem } = validateWhen(answer.when);
    return { document: JSON.parse(serialiseGraphFile(parsed)), when, whenProblem, problems: [] };
  } catch (err) {
    const lines = String(err.message).split('\n');
    const detail = lines.slice(1).map((l) => l.trim()).filter(Boolean);
    return fail((detail.length > 0 ? detail : [err.message]).map((m) => problem('schema', m)));
  }
}

function retryPrompt(prompt, problems, rejectedText) {
  const quoted = rejectedText.length > QUOTE_CHARS ? `${rejectedText.slice(0, QUOTE_CHARS)}...` : rejectedText;
  return `${prompt}\n\nYour previous answer was rejected:\n- ${problems.map((p) => (p.line ? `line ${p.line}: ` : '') + p.message).join('\n- ')}\n\n` +
    `Previous answer:\n${quoted}\n\nAnswer again with ONLY the corrected {"graph": ..., "when": ...} JSON object.`;
}

/**
 * What the draft may do, by the loader's own rule (`automation-module.js#effectiveUses`:
 * declared plus what the typed nodes derive) and its default llm backend. A graph the
 * rule cannot be applied to (an unknown node type throws while deriving) is `null`,
 * which the review shows as "not available" -- never an empty list, which would read
 * as "may do nothing".
 */
function usesOf(document, name) {
  try {
    return [...(effectiveUses(parseGraphFile(document, `the drafted graph for "${name}"`), DEFAULT_LLM_BACKEND) ?? [])];
  } catch {
    return null;
  }
}

/**
 * The load check, in a child process on a throwaway copy: the same script the
 * canvas's Save runs. A child that cannot produce a verdict THROWS -- "could not
 * check" must never read as "passed".
 *
 * @param {{codeRoot: string, dataRoot: string, name: string, graphText: string}} args
 * @returns {Promise<{ok: boolean, problems: object[]}>}
 */
export async function checkGraphInChild({ codeRoot, dataRoot, name, graphText }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-draft-candidate-'));
  try {
    const candidate = path.join(dir, 'graph.json');
    fs.writeFileSync(candidate, graphText, 'utf8');
    const script = path.join(codeRoot, 'scripts', 'check-automation-bodies.js');
    return await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx/esm', script, name, `--graph=${candidate}`], {
        cwd: codeRoot,
        env: { ...process.env, EXSECAI_DATA_DIR: dataRoot },
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += d; });
      child.stderr.on('data', (d) => { stderr += d; });
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`the load check did not finish in ${CHECK_TIMEOUT_MS / 1000}s`));
      }, CHECK_TIMEOUT_MS);
      child.on('error', (err) => { clearTimeout(timer); reject(new Error(`the load check could not start: ${err.message}`)); });
      child.on('close', (code) => {
        clearTimeout(timer);
        let verdict;
        try {
          verdict = JSON.parse(stdout.trim().split('\n').pop() ?? '');
        } catch {
          return reject(new Error(`the load check exited ${code} without a verdict. ${stderr.slice(-400)}`));
        }
        if (typeof verdict.error === 'string') return reject(new Error(`the load check could not run: ${verdict.error}`));
        if (typeof verdict.ok !== 'boolean' || !Array.isArray(verdict.problems)) {
          return reject(new Error('the load check answered an unknown shape'));
        }
        resolve(verdict);
      });
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Draft a graph for `name` from `description`.
 *
 * @param {object} args
 * @param {string} args.dataRoot
 * @param {string} args.name
 * @param {string} args.description
 * @param {string} [args.codeRoot]
 * @param {(prompt: string) => Promise<{text: string, costUsd: number}>} args.ask - one model turn
 * @param {(args: {graphText: string}) => Promise<{ok: boolean, problems: object[]}>} [args.checkGraph]
 *   the load check; defaults to the real child process
 * @returns {Promise<{document: object|null, problems: object[], costUsd: number, valid: boolean, turns: number, effectiveUses: string[]|null, when: object|null, whenProblem: string|null}>}
 *   `document` is the RAW graph.json document (what Save would write); the route compiles it
 *   into the flow-shaped `graph` the canvas reads
 */
export async function draftAutomation({
  dataRoot, name, description, codeRoot = DEFAULT_CODE_ROOT, ask, checkGraph,
}) {
  if (typeof ask !== 'function') throw new Error('draftAutomation needs an `ask` function (one model turn)');
  const check = checkGraph ?? (({ graphText }) => checkGraphInChild({ codeRoot, dataRoot, name, graphText }));
  const prompt = buildDraftPrompt({ codeRoot, dataRoot, name, description });

  let costUsd = 0;
  let turns = 0;
  const turn = async (text) => {
    const answer = await ask(text);
    turns += 1;
    costUsd += Number.isFinite(answer.costUsd) ? answer.costUsd : 0;
    return answer.text;
  };
  const result = (document, problems, when = null, whenProblem = null) => ({
    document,
    problems,
    costUsd,
    valid: document !== null && problems.length === 0,
    turns,
    effectiveUses: document === null ? null : usesOf(document, name),
    when: document === null ? null : when,
    whenProblem: document === null ? null : whenProblem,
  });

  // 1. Ask; one quoted retry when the answer is not a well-formed {graph, when}.
  let text = await turn(prompt);
  let read = readAnswer(text, name);
  if (read.document === null) {
    text = await turn(retryPrompt(prompt, read.problems, text));
    read = readAnswer(text, name);
    if (read.document === null) return result(null, read.problems);
  }

  // 2. The load check, and one repair turn quoting what it found.
  const checked = async (document) => check({ graphText: `${JSON.stringify(document, null, 2)}\n` });
  let { document, when, whenProblem } = read;
  let verdict = await checked(document);
  if (verdict.ok) return result(document, [], when, whenProblem);

  const repairText = await turn(retryPrompt(prompt, verdict.problems, JSON.stringify({ graph: document, when: when ?? undefined }, null, 2)));
  const repaired = readAnswer(repairText, name);
  if (repaired.document === null) {
    // The repair is unusable: hand back the earlier draft with what the check said, plus why the repair was dropped.
    return result(document, [
      ...verdict.problems,
      ...repaired.problems.map((p) => ({ ...p, message: `the repair turn was unusable: ${p.message}` })),
    ], when, whenProblem);
  }
  ({ document, when, whenProblem } = repaired);
  verdict = await checked(document);
  return result(document, verdict.ok ? [] : verdict.problems, when, whenProblem);
}

/**
 * Save a VALID draft as the automation's graph.json, the way a canvas save
 * serialises it (the existing `$schema` is carried forward). Refuses a draft with
 * problems or no graph, writing nothing. This does not approve anything: the plan
 * hash changes with the graph, so an arming task stops running until the owner
 * approves the new plan.
 *
 * @param {{dataRoot: string, name: string, draft: {document: object|null, problems: object[], valid: boolean}}} args
 */
export function writeDraft({ dataRoot, name, draft }) {
  if (!draft.valid || draft.document === null || draft.problems.length > 0) {
    throw new Error(`NOT written: the draft has ${draft.problems.length} problem(s)`);
  }
  const forms = resolveAutomationForms(dataRoot, name);
  if (!forms.hasSplit) throw new Error(`automation "${name}" has no graph.json to replace`);
  const schema = JSON.parse(fs.readFileSync(forms.graphFile, 'utf8')).$schema;
  const parsed = parseGraphFile(draft.document, 'the validated draft');
  atomicWrite(forms.graphFile, serialiseGraphFile(parsed, schema === undefined ? {} : { schema }));
}
