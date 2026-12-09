import fs from 'fs';
import path from 'path';
import { resolveWithin } from '../../../core/safe-path.js';
import { WorkflowError } from '../../../supervisor/workflow-utils.js';
import { writeTextFileAt } from './file-service.js';

/** Files in branch directories that are infrastructure, not deliverables. */
const BRANCH_INFRA_FILES = new Set([
  'ralph-loop.json', 'ralph-loop.log', 'ralph-state.json',
  'PROMPT.md', '.gitignore', '.ralph-pi-runner.mjs',
]);

/** Directories in branch roots that are infrastructure, not deliverables. */
const BRANCH_INFRA_DIRS = new Set(['.git', 'node_modules', '.claude']);

/** Recursive walk helper -- flattens a directory tree into file entries. */
export function walkDir(base, relativeTo, source) {
  const results = [];
  for (const f of fs.readdirSync(base)) {
    const full = path.join(base, f);
    const stat = fs.statSync(full);
    const relPath = path.relative(relativeTo, full).replace(/\\/g, '/');
    if (stat.isDirectory()) {
      results.push(...walkDir(full, relativeTo, source));
    } else {
      results.push({
        name: f,
        path: relPath,
        size: stat.size,
        modified: stat.mtime.toISOString(),
        source,
      });
    }
  }
  return results;
}

export function listOutput(dir) {
  const files = [];

  // Scan output/ and synthesis/ recursively
  for (const [subdir, source] of [['output', 'output'], ['synthesis', 'synthesis']]) {
    const dirPath = path.join(dir, subdir);
    if (fs.existsSync(dirPath)) {
      files.push(...walkDir(dirPath, dir, source));
    }
  }

  // Scan branches/*/  for deliverable files (exclude infrastructure at root only)
  const branchesDir = path.join(dir, 'branches');
  if (fs.existsSync(branchesDir)) {
    for (const branchId of fs.readdirSync(branchesDir)) {
      const branchPath = path.join(branchesDir, branchId);
      if (!fs.statSync(branchPath).isDirectory()) continue;
      for (const f of fs.readdirSync(branchPath)) {
        if (BRANCH_INFRA_FILES.has(f)) continue;           // filter at root only
        const full = path.join(branchPath, f);
        const stat = fs.statSync(full);
        if (stat.isDirectory()) {
          if (BRANCH_INFRA_DIRS.has(f)) continue;           // skip infra dirs
          files.push(...walkDir(full, dir, branchId));       // recurse subdirs
        } else {
          files.push({
            name: f,
            path: `branches/${branchId}/${f}`,
            size: stat.size,
            modified: stat.mtime.toISOString(),
            source: branchId,
          });
        }
      }
    }
  }

  return files;
}

// Containment is `core/safe-path.js#resolveWithin` -- the ONE definition of
// "inside this root", shared with the automation `file` capability. It throws a
// `PathEscapeError`, which like `WorkflowError` extends `ServiceError` with status
// 400, so `handleServiceError` still answers 400 here. It is also stricter than
// the two hand-rolled copies it replaces: it resolves links before comparing, so a
// junction inside a workflow directory pointing outside it is refused.
export function resolveOutputFile(dir, filePath) {
  const absolute = resolveWithin(dir, filePath);
  if (!fs.existsSync(absolute)) {
    throw new WorkflowError('File not found', 404);
  }
  return absolute;
}

// Reading is the shared content contract (lib/file-content-route.js) on the
// path `resolveOutputFile` contains; writing is `file-service.js#writeTextFileAt`,
// the one write guard (415 over a non-text file, expectedModified -> 409).
export function writeOutputFile(dir, filePath, content, options = {}) {
  return writeTextFileAt(resolveOutputFile(dir, filePath), filePath, content, options);
}

export function getLayout(dir) {
  const layoutPath = path.join(dir, 'workflow-layout.json');
  if (!fs.existsSync(layoutPath)) return { positions: {}, viewport: null };
  return JSON.parse(fs.readFileSync(layoutPath, 'utf8'));
}

export function updateLayout(dir, data) {
  fs.writeFileSync(path.join(dir, 'workflow-layout.json'), JSON.stringify(data, null, 2), 'utf8');
  return { ok: true };
}
