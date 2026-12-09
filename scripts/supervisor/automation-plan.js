/**
 * THE PLAN: what an automation will do, before you arm it.
 *
 * `docs/plans/2026-09-03-automation-authoring-walkthrough.md` section 2.4 renders
 * four blocks -- WHEN, THEN, what this will do outside the app, and the "will
 * not" lines -- and section 2.3 insists they be DERIVED rather than written,
 * because a hand-written description of what code does drifts from the code.
 *
 * ---------------------------------------------------------------------------
 * HOW THIS GETS "CANNOT DRIFT" WITHOUT A PARSER
 * ---------------------------------------------------------------------------
 *
 * The design reaches it by AST-extracting every capability call site. That needs
 * a TypeScript parser, and this repo has none: `typescript` is not a root
 * dependency (`tsc` is a GLOBAL install), the only copies live in the client's
 * `node_modules` -- which the server may not reach into -- and a regex is not a
 * parser.
 *
 * So the same guarantee is reached from the other side. An automation DECLARES
 * `uses`, and the host's capability wrappers REFUSE any action outside it
 * (`automation-capabilities.js#enforceDeclaredActions`), live and in preview
 * alike. The declaration cannot drift from the behaviour because behaviour
 * outside the declaration does not run -- it throws, naming the action. A plan
 * built from `uses` is therefore a statement the runtime keeps.
 *
 * `uses` is NAMESPACED (`google:<command>`, `notify`, `state`), so the four
 * blocks below -- reads, WRITES, sends, state -- are one split of one list rather
 * than a field and a branch per capability.
 *
 * The two structural blocks need no declaration at all: they come from the graph
 * the module builds, which is exact.
 *
 * ---------------------------------------------------------------------------
 * WHAT "NO EXECUTION" MEANS HERE
 * ---------------------------------------------------------------------------
 *
 * `build(caps)` runs -- that is how the graph exists -- but NO BODY does. Bodies
 * are the things that call Google and write; `build` only wires them together.
 * The caps handed in for a plan are inert stubs that throw if anything calls
 * them, so a `build` that tried to do real work during planning fails loudly
 * instead of quietly acting.
 */

import { describeAccess } from '../core/agent-access.js';
import { AGENT_CONFIG_KEY, HTTP_WRITE_METHODS } from '../automation/src/graph/define.ts';
import { graphPlaceholders } from '../automation/src/graph/placeholders.ts';
import { nodeType } from '../automation/src/nodes/registry.ts';
import { LOCAL_PATH_FLAGS } from '../automation/src/nodes/types/google.ts';
import { literalHostOf } from '../automation/src/nodes/types/http.ts';
import { PREVIEW_READ_COMMANDS } from './automation-preview.js';

/**
 * Capabilities for PLANNING. Every one throws.
 *
 * `build` is contracted to be pure apart from closing over these
 * (`graph/define.ts`), so a plan that triggers one has found a violation of that
 * contract and should say so rather than perform it.
 */
export function planningCapabilities({ account }) {
  const refuse = (what) => () => {
    throw new Error(
      `an automation called ${what} while its PLAN was being built. build(caps) must only wire ` +
      'the graph -- capabilities belong inside step bodies, which planning never runs.',
    );
  };
  return {
    google: refuse('google'),
    sink: refuse('sink'),
    notify: refuse('notify'),
    state: { read: refuse('state.read'), write: refuse('state.write') },
    file: { read: refuse('file.read'), write: refuse('file.write'), list: refuse('file.list') },
    agent: refuse('agent'),
    // NESTED, mirroring the real shape exactly as `state` and `file` are. A stub
    // that were a bare function would let a `build` calling `llm.ask(...)` die
    // with a TypeError rather than the sentence that says what it did wrong.
    llm: { ask: refuse('llm.ask'), choose: refuse('llm.choose') },
    table: {
      read: refuse('table.read'), lookup: refuse('table.lookup'), append: refuse('table.append'), upsert: refuse('table.upsert'),
    },
    publish: refuse('publish'),
    http: { request: refuse('http.request') },
    ask: refuse('ask'),
    account: account ?? null,
  };
}

/**
 * The agent steps in a graph, read from the graph itself.
 *
 * NOT from `uses`, and that is the point. `uses` says which HARNESSES may be
 * reached; the tier, the working directory and the model are per-node facts that
 * the module's own `build` put into the graph, so they are exact and there is
 * nothing to declare and nothing to drift.
 */
function agentSteps(nodes, edges) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return nodes
    .filter((n) => n.config?.[AGENT_CONFIG_KEY] !== undefined)
    .map((n) => {
      const settings = n.config[AGENT_CONFIG_KEY];
      // The harness and model live on the `model` ATTACHMENT, joined by a model
      // edge -- one fact, one place, which is why the step's config does not
      // repeat them.
      const modelEdge = edges.find((e) => e.kind === 'model' && e.to === n.id);
      const model = modelEdge ? byId.get(modelEdge.from)?.config ?? {} : {};
      return {
        id: n.id,
        harness: model.harness ?? '(none declared)',
        model: model.model ?? null,
        access: settings.access,
        cwd: settings.cwd,
        timeoutMinutes: settings.timeoutMinutes ?? null,
      };
    });
}

/** The methods each `uses` entry covers when no typed node says which it actually calls. */
const HTTP_READ_COVERS = 'GET|HEAD';
const HTTP_WRITE_COVERS = HTTP_WRITE_METHODS.join('|');

/**
 * The hosts of one `http` permission, each with the methods the graph's typed `http` nodes
 * actually call on it (`methods`, possibly empty: a module's own code may call any method
 * the entry covers).
 */
function httpHosts(declared, prefix, nodes, isWrite) {
  return declared
    .filter((a) => a.startsWith(prefix))
    .map((a) => {
      const host = a.slice(prefix.length);
      const methods = [...new Set(nodes
        .filter((n) => n.type === 'http' && HTTP_WRITE_METHODS.includes(n.config?.method) === isWrite && literalHostOf(n.config?.url) === host)
        .map((n) => n.config.method))];
      return { host, methods };
    });
}

/** `google:calendar-list` -> `calendar-list`, and nothing else survives. */
function googleCommands(declared) {
  return declared
    .filter((a) => a.startsWith('google:'))
    .map((a) => a.slice('google:'.length));
}

/**
 * Derive the plan.
 *
 * @param {object} args
 * @param {{id: string, label: string, uses?: readonly string[]}} args.definition
 * @param {{graph: {nodes: readonly object[], edges: readonly object[]}}} args.workflow
 * @param {string} args.file
 */
export function buildPlan({ definition, workflow, file }) {
  const { nodes, edges } = workflow.graph;
  const declared = [...(definition.uses ?? [])].sort();
  const commands = googleCommands(declared);

  const inbound = new Map();
  for (const e of edges) {
    if (e.kind === 'main' || e.kind === 'error') {
      inbound.set(e.to, [...(inbound.get(e.to) ?? []), e]);
    }
  }

  return {
    id: definition.id,
    label: definition.label,
    file,
    // Every CHANGE-ME value still in a node's settings: ONE engine-side finder, so this
    // printout, `--json` and the panels agree on what is unfinished.
    placeholders: graphPlaceholders({ nodes }),
    // id -> label, so every place the printer names a node can say what the canvas says.
    names: Object.fromEntries(nodes.map((n) => [n.id, n.label])),
    triggers: nodes.filter((n) => n.kind === 'trigger').map((n) => n.id),
    steps: nodes
      .filter((n) => n.kind !== 'trigger' && n.kind !== 'note' && n.kind !== 'attachment')
      .map((n) => ({
        id: n.id,
        kind: n.kind,
        // A TYPED node says what it IS ("for-each over {{ x }}"), from its own
        // type's summary -- one wording, owned by the type, so the plan and the
        // canvas cannot describe the same node two ways.
        type: n.type ?? null,
        detail: n.type === undefined ? null : (nodeType(n.type).summary?.(n) ?? n.type),
        outputs: n.outputs ?? null,
        canFail: n.canFail === true,
        retry: n.retry ?? null,
        from: (inbound.get(n.id) ?? []).map((e) => (e.kind === 'error' ? `${e.from} (on failure)` : e.from)),
      })),
    // SPLIT BY THE SAME LIST PREVIEW USES, so "read" means exactly what preview
    // means by it -- one definition of which commands change the world.
    // A DOWNLOAD is a read of Google that ALSO writes a file into the automation's own
    // folder, so it gets its own line rather than passing as a plain read. The set is the
    // google node type's LOCAL_PATH_FLAGS keys -- the commands whose destination the host
    // resolves -- so there is one definition site of which commands write a local file.
    downloads: commands.filter((c) => PREVIEW_READ_COMMANDS.has(c) && Object.hasOwn(LOCAL_PATH_FLAGS, c)),
    reads: commands.filter((c) => PREVIEW_READ_COMMANDS.has(c) && !Object.hasOwn(LOCAL_PATH_FLAGS, c)),
    writes: commands.filter((c) => !PREVIEW_READ_COMMANDS.has(c)),
    // The two bare capabilities, kept as their own fields rather than folded into
    // `writes`: a Telegram message to the owner and a Google mutation are not the
    // same kind of act, and an approver reading one line should not have to work
    // out which is which.
    sends: declared.includes('notify'),
    // A message WITH BUTTONS, after which the run waits for the owner's tap.
    asks: declared.includes('ask'),
    remembers: declared.includes('state'),
    // THE OWNER'S OWN DATA FILES, one per declared `table:<name>`, kept apart from
    // `file:read`/`file:write` because they are a narrower and more specific grant:
    // exactly these CSVs in the automation's data/ folder, read and written.
    tables: declared.filter((a) => a.startsWith('table:')).map((a) => a.slice('table:'.length)),
    // A page on the local hub, which has no authentication.
    publishes: declared.includes('publish'),
    // WEB ADDRESSES, per host. `http:<host>` is a read (GET, HEAD), `http-write:<host>` a write
    // (POST, PUT, PATCH, DELETE). The host is all the plan can bound: the path is a runtime value.
    httpReads: httpHosts(declared, 'http:', nodes, false),
    httpWrites: httpHosts(declared, 'http-write:', nodes, true),
    // TWO FIELDS, because they are two permissions. Reading the owner's notes and
    // rewriting one of his documents are not the same act, and the plan must be
    // able to say an automation may do the first and not the second.
    readsFiles: declared.includes('file:read'),
    writesFiles: declared.includes('file:write'),
    // The BACKENDS a one-shot model call may reach. The same shape as
    // `harnesses` and for the same reason: `uses` bounds where a call may go,
    // and nothing finer can be stated before the run, because the prompt is a
    // runtime value built inside a step body.
    llmBackends: declared.filter((a) => a.startsWith('llm:')).map((a) => a.slice('llm:'.length)),
    // The harnesses this automation may reach at all, from the declaration...
    harnesses: declared.filter((a) => a.startsWith('agent:')).map((a) => a.slice('agent:'.length)),
    // ...and every agent step it actually builds, from the graph.
    agents: agentSteps(nodes, edges),
  };
}

/**
 * The one-column description of a step in the THEN block.
 *
 * An agent's shape names the harness and the TIER, because those are the two
 * facts that decide how much of the rest of this plan still binds.
 */
function shapeOf(step, agent) {
  if (agent) return `AGENT ${agent.harness} (${agent.access})`;
  if (step.detail) return step.outputs ? `${step.detail} -> ${step.outputs.join(' | ')}` : step.detail;
  if (step.kind === 'branch' && step.outputs) return `branch -> ${step.outputs.join(' | ')}`;
  return step.kind;
}

/** `retries up to 3 times, 5s apart` -- the wait in seconds, `no wait` at 0. */
function retryLine({ max, waitMs }) {
  const wait = waitMs === 0 ? 'no wait' : `${waitMs / 1000}s apart`;
  return `retries up to ${max} ${max === 1 ? 'time' : 'times'}, ${wait}`;
}

/** A node as the canvas names it: its label, with the id in brackets only when they differ. */
function nameOf(plan, id) {
  const label = plan.names?.[id];
  return label === undefined || label === id ? id : `${label} [${id}]`;
}

export function renderPlan(plan) {
  const lines = [];
  lines.push(`${plan.id}  --  ${plan.label}`);
  lines.push(plan.file);
  lines.push('');

  if (plan.placeholders.length > 0) {
    lines.push('NOT READY -- fill these before arming');
    lines.push('    These settings still hold a CHANGE-ME placeholder. Approving is still possible;');
    lines.push('    a step that guards against its placeholder refuses to run until each is replaced:');
    for (const p of plan.placeholders) lines.push(`    ${nameOf(plan, p.node)}  ${p.setting} = ${JSON.stringify(p.value)}`);
    lines.push('');
  }

  lines.push('WHEN');
  lines.push(`    a Task with  Type: automation  and  Automation: ${plan.id}  fires`);
  lines.push(`    (its Schedule:, Trigger: or a manual run -- the task arms it, not this file)`);
  lines.push(`    graph entry point(s): ${plan.triggers.map((t) => nameOf(plan, t)).join(', ') || '(none -- this would be refused)'}`);
  lines.push('');

  lines.push('THEN');
  const agentById = new Map(plan.agents.map((a) => [a.id, a]));
  // The name column is as wide as the longest label, so a long label never shoves its row out of line.
  const nameWidth = Math.max(24, ...plan.steps.map((s) => nameOf(plan, s.id).length + 2));
  const fromName = (f) => f.replace(/^(\S+)/, (id) => nameOf(plan, id));
  for (const s of plan.steps) {
    const shape = shapeOf(s, agentById.get(s.id));
    const after = s.from.length > 0 ? `after ${s.from.map(fromName).join(', ')}` : 'after (nothing)';
    // A typed node's description can outrun the column; two spaces keep it apart from `after`.
    lines.push(`    ${nameOf(plan, s.id).padEnd(nameWidth)}${shape.padEnd(28)}${shape.length >= 28 ? '  ' : ''}${after}`);
    if (s.retry) lines.push(`    ${''.padEnd(nameWidth)}${retryLine(s.retry)}`);
    if (s.canFail) lines.push(`    ${''.padEnd(nameWidth)}if it fails, the run continues down its error edge`);
  }
  lines.push('');

  lines.push('WILL DO OUTSIDE THIS APP');
  if (plan.reads.length === 0 && plan.writes.length === 0 && plan.downloads.length === 0 && !plan.sends && !plan.asks
      && !plan.remembers && !plan.readsFiles && !plan.writesFiles && plan.agents.length === 0
      && plan.llmBackends.length === 0 && plan.httpReads.length === 0 && plan.httpWrites.length === 0) {
    lines.push('    nothing -- it declares no outward action at all');
  }
  for (const c of plan.reads) lines.push(`    read   google-all ${c}`);
  for (const c of plan.downloads) lines.push(`    DOWNLOAD  google-all ${c}  -> into its own run folder (a read of Google that saves a file)`);
  for (const c of plan.writes) lines.push(`    WRITE  google-all ${c}`);
  // ONE LINE PER METHOD a typed node calls; a host declared with no such node (a module's own
  // code) names everything its entry covers instead, because nothing narrower is known.
  for (const h of plan.httpReads) {
    for (const m of h.methods.length > 0 ? h.methods : [HTTP_READ_COVERS]) lines.push(`    read   http ${m} ${h.host}`);
  }
  for (const h of plan.httpWrites) {
    for (const m of h.methods.length > 0 ? h.methods : [HTTP_WRITE_COVERS]) lines.push(`    write  http ${m} ${h.host}`);
  }
  // COARSER THAN A google COMMAND, ON PURPOSE, AND IT SAYS SO. A path is a runtime
  // value -- computed inside a step body from data the plan has not seen -- so the
  // ROOT is the only bound that can be stated before the run. Naming a directory
  // here would be a guess dressed as a guarantee, which is the exact defect this
  // project names as its worst: a control that exists and is wrong reads as safety.
  if (plan.readsFiles) {
    lines.push('    read   ANY FILE under your data root (it chooses the path at run time)');
  }
  if (plan.writesFiles) {
    lines.push('    WRITE  ANY FILE under your data root (it chooses the path at run time)');
    lines.push('           -- creating it, or replacing what is there');
  }
  if (plan.sends) {
    lines.push('    SEND   a Telegram message to you, at most once per Ctx.key(...)');
  }
  if (plan.asks) {
    lines.push('    ASK    you on Telegram with buttons and WAIT for your tap, one message per key;');
    lines.push('           the run holds until you answer or the ask expires (no answer = not approved)');
  }
  if (plan.remembers) {
    lines.push(`    state  remembers across runs in the automation's state/<slot>/automation-state.json`);
    lines.push('           (so its SECOND run does not behave like its first)');
  }
  // ONE MODEL TURN, NOT A SESSION -- which is why it is not in the agent block
  // below. What it costs the world is decided entirely by WHERE THE BACKEND RUNS,
  // so the backend is the only thing this line can name: the prompt is built
  // inside a step body at run time out of whatever the earlier steps read, and
  // the plan has not seen any of it. Saying that plainly is the point; implying
  // the host knows what will be sent would be a guess dressed as a guarantee.
  for (const t of plan.tables) {
    lines.push(`    TABLE  ${t}  read and write data/${t}.csv in this automation's folder -- a file you can open in Excel`);
  }
  if (plan.publishes) {
    lines.push('    PUBLISH  put a page from this automation on your local-sites hub. The hub has NO');
    lines.push('           password: every device that can reach this machine (LAN, Tailscale) can read it');
  }
  for (const b of plan.llmBackends) {
    lines.push(`    ASK    ${b}  a language model, one turn per call -- no tools, no session`);
    lines.push('           whatever a step body puts in a prompt goes to that backend, and');
    lines.push('           this plan cannot see what a prompt will contain until it runs');
  }
  // AGENT STEPS GET THEIR OWN BLOCK, and it is the one to read slowly. Every
  // other line above names a single bounded action; each of these starts a whole
  // agent session that this host cannot see inside.
  for (const a of plan.agents) {
    lines.push(`    AGENT  ${nameOf(plan, a.id)}  on ${a.harness}${a.model ? ` (${a.model})` : ''}`);
    lines.push(`           ${describeAccess(a.harness, a.access)}`);
    lines.push(`           working directory: ${a.cwd ?? "the run's own work/ folder"}`);
    if (a.timeoutMinutes) lines.push(`           stopped after ${a.timeoutMinutes} minute(s)`);
  }
  lines.push('');

  const full = plan.agents.filter((a) => a.access === 'full');
  if (full.length > 0) {
    // THE PLAN WITHDRAWS ITS GUARANTEE RATHER THAN PRINTING A FALSE ONE. A
    // full-access agent can write, delete and shell out; keeping the "cannot
    // reach the filesystem or a shell" line beside it would be the exact defect
    // this project names as its worst -- a control that exists and is wrong,
    // which reads as safety.
    lines.push('READ THIS BEFORE ARMING IT');
    lines.push(`    ${full.length} step(s) run an agent with FULL ACCESS: ${full.map((a) => nameOf(plan, a.id)).join(', ')}.`);
    lines.push('    What those steps do is bounded by the harness and the working directory,');
    lines.push('    NOT by the list above -- this host cannot see inside an agent session.');
    lines.push('    Everything else here is still enforced; these are the exception.');
    lines.push('');
  }

  lines.push('WILL NOT');
  lines.push('    perform any action not listed above -- the host refuses it at the call site,');
  lines.push('    so this list cannot drift from what the code does');
  if (plan.agents.length === 0) {
    lines.push('    start an agent session: it declares no harness, so it cannot reach one');
  }
  // THREE STATEMENTS, NOT TWO. "Every command it declares is a read" is false of
  // an automation that declares no command at all -- it reads as a reassurance
  // about Google access it does not have, which is the sort of nearly-true line an
  // approver stops trusting the rest of the block for.
  if (plan.reads.length === 0 && plan.writes.length === 0 && plan.downloads.length === 0) {
    lines.push('    touch Google at all: it declares no google-all command');
  } else if (plan.writes.length === 0) {
    lines.push('    change anything in Google: every command it declares is a read');
  }
  if (!plan.sends && !plan.asks) {
    lines.push('    message you: it does not declare notify or ask, so it cannot reach any channel');
  }
  // FOUR CASES, NOT THREE, because read and write are two permissions and every
  // combination of them is reachable. The write-only one is the easiest to leave
  // out and the one `ambient-watch` actually has: it may create a draft task and
  // may not open any of the owner's files, which is a real reassurance an
  // approver can only get from a line that says it.
  // A declared DOWNLOAD writes a file, so the sentences that say "no file" name it as the exception.
  const dl = plan.downloads.length > 0 ? ', except the downloads above (into its own folder)' : '';
  if (!plan.readsFiles && !plan.writesFiles && plan.tables.length > 0) {
    lines.push(`    open any file except its own table(s) above: it declares no file action${dl}`);
  } else if (!plan.readsFiles && !plan.writesFiles && dl) {
    lines.push(`    open any file: it declares no file action${dl}`);
  } else if (!plan.readsFiles && !plan.writesFiles) {
    lines.push('    open any file: it declares no file action, so it can neither read nor write one');
  } else if (!plan.writesFiles) {
    lines.push(`    change any file: it declares file:read only, so it can look and not touch${dl}`);
  } else if (!plan.readsFiles) {
    lines.push('    read any file: it declares file:write only, so it can create and not look');
  }
  if (plan.readsFiles || plan.writesFiles) {
    lines.push('    leave your data root: an absolute path is refused and no "../" can escape it,');
    lines.push('    so it cannot reach this app\'s own code');
  }
  if (!plan.publishes) {
    lines.push('    publish anything: it does not declare publish, so nothing it makes reaches the local hub');
  }
  if (plan.llmBackends.length === 0) {
    lines.push('    ask a language model anything: it declares no llm backend, so it cannot reach one');
  }
  if (plan.httpReads.length === 0 && plan.httpWrites.length === 0) {
    lines.push('    reach any web address: it declares no http or http-write host');
  } else if (plan.httpWrites.length === 0) {
    lines.push('    change anything on the web: it declares http (GET and HEAD) hosts only');
  }
  // WITHDRAWN, not printed beside its own counterexample. A full-access agent
  // reaches the filesystem and a shell by design, so this line is simply false
  // once one exists -- and a plan that keeps a guarantee it no longer holds
  // teaches the reader to stop checking the ones it does.
  //
  // THE NETWORK HALF IS WITHDRAWN SEPARATELY, AND THAT IS THE HARDER ONE. An
  // `llm` call reaches the network by definition -- sending the owner's email
  // subjects, task logs or whatever else the prompt was built from to the
  // backend. A read-only agent raises no warning block, so before this split the
  // only thing an approver read about the network on such a page was a sentence
  // that was false. The filesystem and shell halves still hold, so they stay:
  // dropping a true guarantee is as dishonest as keeping a false one.
  //
  // AN `http` HOST WITHDRAWS THE NETWORK HALF TOO, for the same reason: the hosts are named
  // above, but this line would still read as "no network beyond the actions", and a web
  // address IS the network.
  const httpDeclared = plan.httpReads.length > 0 || plan.httpWrites.length > 0;
  if (full.length === 0 && plan.llmBackends.length === 0 && !httpDeclared) {
    lines.push('    reach the network, filesystem or a shell except through those actions');
  } else if (full.length === 0) {
    lines.push('    reach the filesystem or a shell except through those actions');
    if (plan.llmBackends.length > 0) {
      lines.push('    -- the NETWORK is deliberately absent from that line: an llm call reaches it,');
      lines.push(`       and ${plan.llmBackends.join(', ')} decides where the prompt goes`);
    }
    if (httpDeclared) {
      lines.push('    -- the NETWORK is deliberately absent from that line: an http call reaches it,');
      lines.push('       though only the host(s) listed above, and it cannot follow a redirect to another host');
    }
  }
  lines.push('');

  lines.push('ALSO WRITES');
  lines.push(`    one at-most-once record per Ctx.key(...) under the automation's state/<slot>/automation-writes/`);
  lines.push('');
  // NAME THE FORM IT CAME FROM. A module's shape is recovered by CALLING
  // `build(caps)`, a split automation's is read straight out of `graph.json`, and
  // an approver deciding how much to trust this page should be told which --
  // the second is the file itself, the first is the result of running a function.
  lines.push(plan.file.endsWith('.json')
    ? 'Derived from graph.json: the shape is the file, the actions are its `uses` plus what its typed nodes perform.'
    : 'Derived from the module: the shape from the graph it builds, the actions from');
  lines.push(plan.file.endsWith('.json')
    ? 'No step body ran. `scripts/preview-automation.js` runs it for real.'
    : 'its `uses`. No step body ran. `scripts/preview-automation.js` runs it for real.');

  return lines.join('\n');
}
