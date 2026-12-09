/**
 * council-export.js -- pure formatting for durable verdict records.
 * No I/O here; the service owns file writes.
 */

/** Render one council verdict as an appendable markdown block. */
export function formatVerdictRecord(council, now = new Date()) {
  if (!council?.verdict?.markdown) throw new Error('Council has no verdict to export');
  const date = now.toISOString().slice(0, 10);
  const panel = (council.panel || []).map((s) => s.label).filter(Boolean).join(', ');
  return [
    `## ${date} -- ${council.name}`,
    '',
    `- Question: ${council.question || council.name}`,
    `- Panel: ${panel}`,
    `- Workflow: ${council.workflow || 'full'} (${council.rounds || '?'} rounds)`,
    `- Council id: ${council.id}`,
    '',
    council.verdict.markdown.trim(),
    '',
  ].join('\n');
}
