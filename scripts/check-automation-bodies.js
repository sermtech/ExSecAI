#!/usr/bin/env node
/**
 * Check a split automation's `bodies.ts` BEFORE it is saved: does it typecheck,
 * and does it load?
 *
 *   node --import tsx/esm scripts/check-automation-bodies.js <name> [--bodies=<file>] [--graph=<file>]
 *
 * `--bodies` checks that file IN PLACE OF the automation's own `bodies.ts`, and
 * `--graph` that file in place of its `graph.json` -- which is how the dashboard
 * checks a code edit (E1) or a topology edit (E2) before writing it. Without
 * them, the files on disk are checked. An automation with no `bodies.ts` is
 * still LOADED (every body-requiring node must then be an agent step); only the
 * typecheck is skipped, having nothing to check. Prints ONE JSON line, `{ok, problems}`, and exits 0
 * when ok, 1 when there are problems.
 *
 * THIS NEVER WRITES INTO THE DATA ROOT. Both checks run against a throwaway
 * copy (`graph.json` + the candidate `bodies.ts`) in the OS temp dir, removed
 * after -- the loader generates its `engine.ts` scaffold wherever it runs, and a
 * check must not touch the live root to answer a question about a draft.
 *
 * THE TWO CHECKS, and what each can see:
 *
 * 1. TYPECHECK, with `scripts/automation/tsconfig.json`'s own options (strict,
 *    `noUncheckedIndexedAccess`) -- the standard the shipped templates are held
 *    to. The runtime scaffold re-exports the engine by `file:///` URL, which
 *    TypeScript's module resolution cannot follow (measured: every import would
 *    read as missing), so the copy gets a PATH-based shim for this step.
 *    Executes nothing.
 * 2. LOAD, through the real `loadAutomation`, with `planningCapabilities` -- all
 *    of which THROW, so the factory can close over them and never reach a
 *    mailbox. This is what refuses a step left without a body, a factory that
 *    does not default-export, a non-function body. It DOES import the author's
 *    module, exactly as every run does; it runs in its own process for that
 *    reason, so a hang or a crash takes this process down and not the server.
 *
 * The account is a PROBE value: a factory may refuse to build without one
 * (priority-inbox does), and the account is a runtime value no load check needs.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import ts from 'typescript';

import { resolveDataRoot } from './core/data-root.js';
import { exitOnHelp } from './core/cli-help.js';
import { resolveAutomationForms } from './core/automation-paths.js';
import { loadAutomation } from './supervisor/automation-module.js';
import { PLANNING_RUN_DIR, createNodeEnv } from './supervisor/automation-node-env.js';
import { planningCapabilities } from './supervisor/automation-plan.js';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROBE_ACCOUNT = 'bodies-check@example.invalid';

/**
 * @param {{ dataRoot: string, codeRoot: string, name: string, bodiesFile?: string, graphFile?: string }} args
 * @returns {Promise<{ ok: boolean, problems: {kind: 'type'|'load', line: number|null, column: number|null, message: string}[] }>}
 */
export async function checkAutomationBodies({ dataRoot, codeRoot, name, bodiesFile, graphFile }) {
  const forms = resolveAutomationForms(dataRoot, name);
  if (!forms.hasSplit) throw new Error(`"${name}" is not a split automation (no ${forms.graphFile})`);
  const graph = graphFile ?? forms.graphFile;
  if (!fs.existsSync(graph)) throw new Error(`no graph file to check at ${graph}`);
  // An EXPLICIT candidate must exist; the automation's own file may be absent.
  if (bodiesFile !== undefined && !fs.existsSync(bodiesFile)) throw new Error(`no bodies file to check at ${bodiesFile}`);
  const candidate = bodiesFile ?? (fs.existsSync(forms.bodiesFile) ? forms.bodiesFile : null);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-bodies-check-'));
  try {
    const dir = path.join(work, 'AUTOMATIONS', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(graph, path.join(dir, 'graph.json'));
    if (candidate !== null) fs.copyFileSync(candidate, path.join(dir, 'bodies.ts'));

    const problems = candidate === null
      ? []
      : typecheck(path.join(work, 'AUTOMATIONS'), path.join(dir, 'bodies.ts'), codeRoot);
    // A file that does not typecheck is not also LOADED: the loader would report
    // the same fault less precisely, or run a module the compiler already refused.
    if (problems.length > 0) return { ok: false, problems };

    try {
      await loadAutomation({
        dataRoot: work,
        codeRoot,
        name,
        makeCaps: () => planningCapabilities({ account: PROBE_ACCOUNT }),
        nodeEnv: createNodeEnv({ runDir: PLANNING_RUN_DIR }).nodeEnv,
      });
    } catch (err) {
      return { ok: false, problems: [{ kind: 'load', line: null, column: null, message: err.message }] };
    }
    return { ok: true, problems: [] };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Strict typecheck of one file, reporting only diagnostics IN that file.
 * @param {string} automationsDir @param {string} file @param {string} codeRoot
 * @returns {{kind: 'type'|'load', line: number|null, column: number|null, message: string}[]}
 */
function typecheck(automationsDir, file, codeRoot) {
  const engine = path.join(codeRoot, 'scripts', 'automation', 'src', 'graph');
  fs.writeFileSync(
    path.join(automationsDir, 'engine.ts'),
    `export * from ${JSON.stringify(path.join(engine, 'authoring.ts').replace(/\\/g, '/'))};\n` +
    `export * from ${JSON.stringify(path.join(engine, 'define.ts').replace(/\\/g, '/'))};\n` +
    `export * from ${JSON.stringify(path.join(engine, 'library.ts').replace(/\\/g, '/'))};\n`,
    'utf8',
  );
  const tsconfig = path.join(codeRoot, 'scripts', 'automation', 'tsconfig.json');
  const raw = ts.readConfigFile(tsconfig, ts.sys.readFile);
  if (raw.error) throw new Error(`cannot read ${tsconfig}: ${ts.flattenDiagnosticMessageText(raw.error.messageText, ' ')}`);
  const { options } = ts.convertCompilerOptionsFromJson(raw.config.compilerOptions, path.dirname(tsconfig));
  // `types: ["node"]` resolves from the tsconfig's directory, not the temp copy's.
  options.typeRoots = [path.join(codeRoot, 'node_modules', '@types')];
  options.noEmit = true;

  const program = ts.createProgram([file], options);
  const target = path.resolve(file).toLowerCase();
  return ts.getPreEmitDiagnostics(program)
    // THE ENGINE IS NOT ON TRIAL. A fault inside the repo's own sources is
    // `npm run typecheck:automation`'s to report, not a reason to refuse an edit.
    .filter((d) => d.file === undefined || path.resolve(d.file.fileName).toLowerCase() === target)
    .map((d) => {
      const pos = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start) : null;
      return {
        kind: /** @type {'type'} */ ('type'),
        line: pos ? pos.line + 1 : null,
        column: pos ? pos.character + 1 : null,
        message: ts.flattenDiagnosticMessageText(d.messageText, ' '),
      };
    });
}

// --- CLI ---------------------------------------------------------------------

const invokedDirectly = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
  const USAGE = 'usage: node --import tsx/esm scripts/check-automation-bodies.js <name> [--bodies=<file>] [--graph=<file>]';
  exitOnHelp(USAGE);
  const name = process.argv.slice(2).find((a) => !a.startsWith('--'));
  const bodiesArg = process.argv.find((a) => a.startsWith('--bodies='));
  const graphArg = process.argv.find((a) => a.startsWith('--graph='));
  if (!name) {
    console.error(USAGE);
    process.exit(2);
  }
  try {
    const result = await checkAutomationBodies({
      dataRoot: resolveDataRoot({ codeRoot: CODE_ROOT }),
      codeRoot: CODE_ROOT,
      name,
      ...(bodiesArg ? { bodiesFile: bodiesArg.slice('--bodies='.length) } : {}),
      ...(graphArg ? { graphFile: graphArg.slice('--graph='.length) } : {}),
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(result.ok ? 0 : 1);
  } catch (err) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: err.message })}\n`);
    process.exit(2);
  }
}
