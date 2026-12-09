import type { RalphLoop } from './types/ralph';
import type { Task } from './types/task';

/**
 * Build a pre-fill context block for the chat panel.
 * Each builder returns a formatted string that gives the AI agent
 * enough metadata to understand and act on the entity.
 */

/** Join non-null lines and append a trailing blank line. */
function formatBlock(lines: (string | null | undefined)[]): string {
  return lines.filter(Boolean).join('\n') + '\n\n';
}

export function buildRalphLoopContext(loop: RalphLoop): string {
  const mode = loop.mode || 'prd';
  let progress = '';
  if (mode === 'prd') {
    progress = `${loop.storiesDone || 0}/${loop.storiesTotal || 0} stories complete`;
  } else if (mode === 'evolve') {
    progress = `Best score: ${loop.bestScore ?? 0}`;
  }

  const mainFile = mode === 'evolve' ? (loop.evolveFile || 'evolve.md') : loop.prdFile;

  return formatBlock([
    `[Context: Ralph Loop '${loop.name}']`,
    `Directory: ${loop.directory}`,
    `Mode: ${mode.toUpperCase()} | Agent: ${loop.agent} | Status: ${loop.status}`,
    `Progress: ${progress}`,
    `Main file: ${mainFile}`,
    loop.category ? `Category: ${loop.category}` : null,
  ]);
}

export function buildRalphLoopsPageContext(loops: RalphLoop[]): string {
  const statusCounts: Record<string, number> = {};
  for (const l of loops) {
    statusCounts[l.status] = (statusCounts[l.status] || 0) + 1;
  }
  const breakdown = Object.entries(statusCounts)
    .map(([s, c]) => `${s}: ${c}`)
    .join(', ');

  return formatBlock([
    `[Context: Ralph Loops Overview]`,
    `Total loops: ${loops.length}`,
    `Status: ${breakdown || 'none'}`,
  ]);
}

export function buildWorkflowContext(wf: { name: string; folder?: string; id?: string; status: string; phases?: { branches?: unknown[] }[] }): string {
  const phaseCount = wf.phases?.length || 0;
  const branchCount = wf.phases?.reduce((sum, p) => sum + (p.branches?.length || 0), 0) || 0;

  return formatBlock([
    `[Context: Workflow '${wf.name}']`,
    `Folder: ${wf.folder || wf.id || 'unknown'}`,
    `Status: ${wf.status}`,
    `Phases: ${phaseCount} | Branches: ${branchCount}`,
  ]);
}

export function buildTaskContext(task: Task): string {
  return formatBlock([
    `[Context: Task '${task.title || task.name}']`,
    `Project: ${task.project} | Status: ${task.status} | Priority: ${task.priority}`,
    task.agent ? `Agent: ${task.agent}` : null,
    `Output dir: ${task.outputDir}`,
  ]);
}
