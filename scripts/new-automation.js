#!/usr/bin/env node
/**
 * Copy a shipped automation TEMPLATE into your data root, ready to edit.
 *
 *   node --import tsx/esm scripts/new-automation.js <template> [<name>]
 *   node --import tsx/esm scripts/new-automation.js            (lists the templates)
 *
 * The tsx loader is required for the same reason the other two automation CLIs
 * need it: this reaches the loader in `supervisor/automation-module.js`, which
 * imports the graph schema, and the engine is TypeScript.
 *
 * ---------------------------------------------------------------------------
 * WHY A COPY AND NOT A RE-EXPORT
 * ---------------------------------------------------------------------------
 *
 * `test/manual/live-automation-fire.mjs` reaches the shipped `morning-readiness`
 * with a one-line `export { default } from "file:///.../morning-readiness.declared.ts"`,
 * and for a test that is right: it proves the loader without making a second
 * definition of the same automation.
 *
 * A TEMPLATE IS THE OPPOSITE CASE. It exists to be edited -- the account list,
 * the quiet hours, the queue, the spreadsheet id are all literals near the top,
 * because `docs/plans/2026-09-03-automation-authoring-walkthrough.md` decided that
 * the "editable chips" of an automation are literals in its source. You cannot
 * edit a re-export. So this copies, and the copy is yours.
 *
 * ---------------------------------------------------------------------------
 * THE TWO REWRITES, AND WHY EACH IS CHECKED
 * ---------------------------------------------------------------------------
 *
 * A template lives inside the repo and imports the engine by relative path
 * (`../graph/authoring.ts`). A copy in a DATA root cannot: there is no
 * `node_modules` beside it and the two roots may be on different drives. It must
 * import `./engine.ts`, the shim the loader generates.
 *
 * And `loadAutomation` REFUSES a module whose declared id disagrees with its
 * filename, so copying `daily-brief` to `morning-brief` has to rewrite the id
 * too. Every template names it once, as `const ID = '...'`, precisely so this is
 * one line rather than a search through the body.
 *
 * BOTH REWRITES ARE VERIFIED, not assumed. `String.replace` is silent on no
 * match, so a template that stopped matching would be copied unchanged and fail
 * later with an import error nobody could trace back to here.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

import { resolveDataRoot } from './core/data-root.js';
import { exitOnHelp } from './core/cli-help.js';
import {
  AUTOMATION_BODIES_FILE,
  AUTOMATION_EXT,
  AUTOMATION_GRAPH_FILE,
  assertAutomationName,
  ensureAutomationScaffold,
  resolveAutomationForms,
  resolveAutomationModule,
  resolveAutomationSplitDir,
  resolveAutomationsDir,
} from './supervisor/automation-module.js';
import { GRAPH_SCHEMA_FILE } from './automation/src/graph/graph-file.ts';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Where the shipped templates live. Typechecked by `npm run typecheck:automation`. */
export const TEMPLATES_DIR = path.join(CODE_ROOT, 'scripts', 'automation', 'src', 'automations');

const TEMPLATE_SUFFIX = '.declared.ts';

/** The line a template must carry, and the one the rename rewrites. */
const idLineFor = (name) => new RegExp(`^const ID = '${name}';$`, 'm');

/**
 * Every template that can be copied, by name.
 *
 * A file in this directory is a TEMPLATE when it declares `const ID = '<its own
 * name>'` -- the same line the rename rewrites. That is not a naming convention
 * dressed up as a check: `chain-thinker.declared.ts` sits here too and is
 * round-trip test infrastructure, not an automation (it default-exports a bare
 * `workflow`, has no `defineAutomation` and takes its capabilities through a
 * module-level `bindCapabilities`). Copying it would produce a file the loader
 * refuses. Listing by the property that makes a copy work is exact; listing by
 * the `.declared.ts` suffix would offer it.
 */
export function listTemplates(dir = TEMPLATES_DIR) {
  const modules = fs.readdirSync(dir)
    .filter((f) => f.endsWith(TEMPLATE_SUFFIX))
    .map((f) => f.slice(0, -TEMPLATE_SUFFIX.length))
    .filter((name) => idLineFor(name).test(fs.readFileSync(path.join(dir, `${name}${TEMPLATE_SUFFIX}`), 'utf8')));

  const split = listSplitTemplates(dir);

  // A NAME IN BOTH FORMS IS REFUSED, not ordered. Copying is the one moment a
  // person is choosing what to start from, and silently handing them the other
  // form is the same defect the loader refuses on the data-root side.
  const clash = split.filter((name) => modules.includes(name));
  if (clash.length > 0) {
    throw new Error(
      `templates ${clash.join(', ')} exist in BOTH forms under ${dir}. A copy would have to pick ` +
      'one. Delete or rename the module form (.declared.ts) once its split form is proved.',
    );
  }

  return [...modules, ...split].sort();
}

/** Directory templates: `<name>/graph.json` plus (usually) `<name>/bodies.ts`. */
function listSplitTemplates(dir) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, AUTOMATION_GRAPH_FILE)))
    .map((e) => e.name);
}

/** Which form a template is in, or null when there is no such template. */
export function templateForm(template, dir = TEMPLATES_DIR) {
  if (fs.existsSync(path.join(dir, `${template}${TEMPLATE_SUFFIX}`))) return 'module';
  if (fs.existsSync(path.join(dir, template, AUTOMATION_GRAPH_FILE))) return 'split';
  return null;
}

export function templatePath(template, dir = TEMPLATES_DIR) {
  return templateForm(template, dir) === 'split'
    ? path.join(dir, template)
    : path.join(dir, `${template}${TEMPLATE_SUFFIX}`);
}

/**
 * The copy transform: repo source in, data-root source out.
 *
 * @param {string} source - the template's text
 * @param {string} template - the template's own name, as it appears in `const ID`
 * @param {string} name - the name the copy will be saved under
 */
export function renderTemplate(source, template, name) {
  // Not a `/g` regex reused across `test` and `replace`: `test` advances
  // `lastIndex` and a shared object is how that pair starts skipping matches.
  if (!/from '\.\.\/graph\/[A-Za-z0-9._-]+\.ts'/.test(source)) {
    throw new Error(
      `template "${template}" imports nothing from ../graph/. A template must import the engine ` +
      "by relative path, so the copy can be repointed at './engine.ts'.",
    );
  }
  let out = source.replace(/from '\.\.\/graph\/[A-Za-z0-9._-]+\.ts'/g, "from './engine.ts'");

  const idLine = idLineFor(template);
  if (!idLine.test(out)) {
    throw new Error(
      `template "${template}" has no \`const ID = '${template}';\` line. That single line is what ` +
      'lets a copy be renamed, because the loader refuses a module whose id disagrees with its filename.',
    );
  }
  out = out.replace(idLine, `const ID = '${name}';`);

  return out;
}

/**
 * Copy one template into a data root.
 *
 * @param {object} args
 * @param {string} args.dataRoot
 * @param {string} args.codeRoot
 * @param {string} args.template
 * @param {string} [args.name] - defaults to the template's own name
 * @param {boolean} [args.force] - overwrite an existing file
 * @param {string} [args.templatesDir]
 * @returns {{ file: string, name: string, form: 'module'|'split', files?: string[] }}
 *   `files` (split form) lists the support files copied beside graph.json.
 */
export function createAutomation({ dataRoot, codeRoot, template, name, force = false, templatesDir = TEMPLATES_DIR }) {
  const target = assertAutomationName(name || template);
  const form = templateForm(template, templatesDir);
  if (form === null) {
    throw new Error(
      `no template named "${template}". Available: ${listTemplates(templatesDir).join(', ')}`,
    );
  }

  const dir = resolveAutomationsDir(dataRoot);
  fs.mkdirSync(dir, { recursive: true });
  // Written now rather than on the first run, so the copy resolves in an editor
  // the moment it lands. The loader rewrites it on every run anyway.
  ensureAutomationScaffold(dir, codeRoot);

  return form === 'split'
    ? copySplitTemplate({ templatesDir, template, target, dataRoot, force })
    : copyModuleTemplate({ templatesDir, template, target, dataRoot, force });
}

function copyModuleTemplate({ templatesDir, template, target, dataRoot, force }) {
  const from = templatePath(template, templatesDir);
  const file = resolveAutomationModule(dataRoot, target);
  clearName(dataRoot, target, force);
  fs.writeFileSync(file, renderTemplate(fs.readFileSync(from, 'utf8'), template, target), 'utf8');
  return { file, name: target, form: 'module' };
}

/**
 * Copy a SPLIT template: `graph.json`, `bodies.ts` and every support file into `AUTOMATIONS/<name>/`.
 *
 * Three rewrites, each VERIFIED for the same reason the module form's two are --
 * `String.replace` is silent on no match, so a template that stopped matching
 * would be copied unchanged and fail later with an error nobody could trace back
 * to here:
 *
 *   graph.json  `"id"`      -> the new name, so the loader's directory/id check passes
 *   graph.json  `"$schema"` -> `../automation-graph.schema.json`, the copy the
 *                              scaffold writes beside `engine.ts`
 *   bodies.ts   `../../graph/*.ts` -> `../engine.ts`, one level deeper than the
 *                              module form because the copy sits in its own directory
 *
 * `bodies.ts` is OPTIONAL here and its absence is not an error: an automation
 * whose every step is a config-declared agent step needs no code at all. The
 * loader is what refuses a graph with a step that has neither.
 *
 * EVERYTHING ELSE BESIDE graph.json COPIES VERBATIM (`rules/`, `templates/`,
 * `data/`, `layout.json`, ...). A typed template reads its rules with
 * `{{ file "rules/important.md" }}`; a copy without them cannot run. The copy is
 * exclusive (never overwrites) and VERIFIED byte for byte afterwards, and a
 * failure removes the half-made directory rather than leaving an automation that
 * loads and then fails on a missing file.
 */
function copySplitTemplate({ templatesDir, template, target, dataRoot, force }) {
  const fromDir = templatePath(template, templatesDir);
  const toDir = resolveAutomationSplitDir(dataRoot, target);
  const file = path.join(toDir, AUTOMATION_GRAPH_FILE);
  // Before anything is cleared or written: a refusal here costs nothing.
  const support = listTemplateSupportFiles(fromDir);
  clearName(dataRoot, target, force);

  fs.mkdirSync(toDir, { recursive: true });
  try {
    fs.writeFileSync(
      file,
      renderGraphFile(fs.readFileSync(path.join(fromDir, AUTOMATION_GRAPH_FILE), 'utf8'), template, target),
      'utf8',
    );

    const fromBodies = path.join(fromDir, AUTOMATION_BODIES_FILE);
    if (fs.existsSync(fromBodies)) {
      fs.writeFileSync(
        path.join(toDir, AUTOMATION_BODIES_FILE),
        renderBodies(fs.readFileSync(fromBodies, 'utf8'), template),
        'utf8',
      );
    }

    copyTemplateSupportFiles(fromDir, toDir, support);
    verifyTemplateCopy(fromDir, toDir, support);
  } catch (err) {
    // Nothing of this copy existed before (clearName made the name free), so removing it loses no one's work.
    fs.rmSync(toDir, { recursive: true, force: true });
    throw err;
  }

  return { file, name: target, form: 'split', files: support };
}

/** Files a split template's copy transforms itself; every other file beside them is support. */
const RENDERED_FILES = new Set([AUTOMATION_GRAPH_FILE, AUTOMATION_BODIES_FILE]);

/**
 * Code a copy could not repoint at `./engine.ts`: `renderBodies` rewrites the
 * imports of `bodies.ts` only, so a helper module copied verbatim would import the
 * repo's engine by a path that does not exist in a data root.
 */
const CODE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;

/**
 * Every support file of a split template, as sorted forward-slash paths relative
 * to `templateDir`. Throws, before anything is copied, on a code file or on
 * anything that is not a plain file or folder (a link could point out of the
 * template).
 */
export function listTemplateSupportFiles(templateDir) {
  const out = [];
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(templateDir, rel), { withFileTypes: true })) {
      const relPath = rel === '' ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(relPath);
      } else if (!entry.isFile()) {
        throw new Error(`template file ${relPath} is not a plain file or folder (a link?), so it cannot be copied faithfully.`);
      } else if (rel === '' && RENDERED_FILES.has(entry.name)) {
        continue;
      } else if (CODE_FILE.test(entry.name)) {
        throw new Error(
          `template file ${relPath} is code. A copy repoints the imports of ${AUTOMATION_BODIES_FILE} only, so a ` +
          'second code file would import the repo by a path that does not exist in a data root. Keep template code in ' +
          `${AUTOMATION_BODIES_FILE}; the rest of the folder is for rules, templates and data.`,
        );
      } else {
        out.push(relPath);
      }
    }
  };
  walk('');
  return out.sort();
}

/**
 * Copy `files` (relative paths from `listTemplateSupportFiles`) from `fromDir` to
 * `toDir`, creating folders as needed. EXCLUSIVE: a file that already exists is an
 * error and is left exactly as it was.
 */
export function copyTemplateSupportFiles(fromDir, toDir, files) {
  for (const rel of files) {
    const to = path.join(toDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(fromDir, ...rel.split('/')), to, fs.constants.COPYFILE_EXCL);
  }
}

/** Every file in `files` exists in `toDir` and is byte-identical to its source, or this throws naming the first that is not. */
export function verifyTemplateCopy(fromDir, toDir, files) {
  for (const rel of files) {
    const to = path.join(toDir, ...rel.split('/'));
    if (!fs.existsSync(to)) throw new Error(`copy verification failed: ${rel} is missing from ${toDir}`);
    if (!fs.readFileSync(path.join(fromDir, ...rel.split('/'))).equals(fs.readFileSync(to))) {
      throw new Error(`copy verification failed: ${rel} differs from the template's`);
    }
  }
}

/**
 * Make the name free, in BOTH forms, or refuse.
 *
 * THE CROSS-FORM CASE IS THE ONE THAT MATTERS, and a test caught it. Checking
 * only the form being written would let `daily-brief.ts` and `daily-brief/`
 * coexist -- which the loader then refuses outright, so the copy would appear to
 * succeed and the automation would be unrunnable until someone worked out which
 * of two files to delete. A name holds ONE automation, whatever shape it is in.
 *
 * `--force` therefore removes the OTHER form too. Overwriting one file and
 * leaving the other is the same broken state with an extra step.
 */
function clearName(dataRoot, target, force) {
  const forms = resolveAutomationForms(dataRoot, target);
  const existing = [
    ...(forms.hasModule ? [forms.modulePath] : []),
    ...(forms.hasSplit ? [forms.graphFile] : []),
  ];
  if (existing.length === 0) return;
  if (!force) {
    throw new Error(
      `${existing.join(' and ')} already exists. Pick another name, or pass --force to overwrite it.`,
    );
  }
  if (forms.hasModule) fs.rmSync(forms.modulePath, { force: true });
  if (forms.hasSplit) fs.rmSync(forms.splitDir, { recursive: true, force: true });
}

/** The `graph.json` transform: repo-relative schema out, data-root schema and the new id in. */
export function renderGraphFile(source, template, name) {
  const idLine = new RegExp(`("id"\\s*:\\s*)"${template}"`);
  if (!idLine.test(source)) {
    throw new Error(
      `template "${template}" has no \`"id": "${template}"\` in its ${AUTOMATION_GRAPH_FILE}. That ` +
      'field is what lets a copy be renamed, because the loader refuses a graph whose id ' +
      'disagrees with its directory name.',
    );
  }
  let out = source.replace(idLine, `$1"${name}"`);

  const schemaLine = /("\$schema"\s*:\s*)"[^"]*automation-graph\.schema\.json"/;
  if (!schemaLine.test(out)) {
    throw new Error(
      `template "${template}" has no "$schema" pointing at ${GRAPH_SCHEMA_FILE}. It is what gives ` +
      'the copy completion and inline errors in an editor, so a template without one would hand ' +
      'the author a plain JSON file.',
    );
  }
  out = out.replace(schemaLine, `$1"../${GRAPH_SCHEMA_FILE}"`);

  return out;
}

/** The `bodies.ts` transform: one level deeper than the module form's. */
export function renderBodies(source, template) {
  if (!/from '\.\.\/\.\.\/graph\/[A-Za-z0-9._-]+\.ts'/.test(source)) {
    throw new Error(
      `template "${template}" imports nothing from ../../graph/ in ${AUTOMATION_BODIES_FILE}. A ` +
      "split template must import the engine by relative path, so the copy can be repointed at '../engine.ts'.",
    );
  }
  return source.replace(/from '\.\.\/\.\.\/graph\/[A-Za-z0-9._-]+\.ts'/g, "from '../engine.ts'");
}

// --- CLI --------------------------------------------------------------------

function usageText() {
  return 'usage: node --import tsx/esm scripts/new-automation.js <template> [<name>] [--force]\n\ntemplates:\n'
    + listTemplates().map((t) => `    ${t}\n`).join('');
}

function main(argv) {
  exitOnHelp(usageText(), argv.slice(2));
  const rest = argv.slice(2).filter((a) => !a.startsWith('--'));
  const force = argv.includes('--force');
  const [template, name] = rest;

  if (!template) {
    process.stderr.write(usageText());
    return 2;
  }

  const dataRoot = resolveDataRoot({ codeRoot: CODE_ROOT });
  try {
    const created = createAutomation({ dataRoot, codeRoot: CODE_ROOT, template, name, force });
    console.log(`\ncreated ${created.file}`);
    if (created.files?.length) console.log(`copied ${created.files.length} support file(s): ${created.files.join(', ')}`);
    console.log('');
    console.log('next:');
    console.log(created.form === 'split'
      ? `    1. edit the literals in ${created.name}/${AUTOMATION_BODIES_FILE}; the wiring is ${created.name}/${AUTOMATION_GRAPH_FILE}`
      : `    1. edit the literals near the top of ${created.name}${AUTOMATION_EXT}`);
    console.log(`    2. node --import tsx/esm scripts/plan-automation.js ${created.name}      (what it WILL do)`);
    console.log(`    3. node --import tsx/esm scripts/preview-automation.js ${created.name}   (what it DID do)`);
    console.log('    4. add a task with  Type: automation  and  Automation: ' + created.name + '\n');
    return 0;
  } catch (err) {
    console.error(`\ncannot create "${name || template}":\n  ${err.message}\n`);
    return 1;
  }
}

// Only when run as a script -- the exports above are what the tests drive.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv));
}
