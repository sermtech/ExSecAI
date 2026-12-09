/** Display helpers for ICM markdown in the node view. Neither parses the ICM format; `icm.py` does. */

/** Show a leading `---` YAML block as a code block; markdown would read it as a heading. Display only. */
export function fenceFrontmatter(text: string): string {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  return m ? '```yaml\n' + m[1] + '\n```\n\n' + text.slice(m[0].length) : text;
}

/** A piece's body without its leading `---` YAML block: what `write-section <piece> body` replaces. */
export function pieceBody(text: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text);
  return (m ? text.slice(m[0].length) : text).replace(/^\s+/, '');
}

const DIRECTIVE = /^[A-Z][A-Za-z-]*( [A-Za-z-]+)?:(\s|$)/;

/**
 * A step's or piece's LEADING directive lines (`Persona:`, `Skills:`, `Load:`,
 * `Outputs:`, `Checks:` ...) one per line: markdown joins adjacent lines into one
 * paragraph, so each gets a hard break (`\`) when a non-blank line follows it.
 * Skips a leading `---` block and `#` headings; only the first run is touched.
 * Display only -- the file is never rewritten.
 */
export function breakDirectives(text: string): string {
  const lines = text.split('\n');
  let i = 0;
  if (lines[0]?.trimEnd() === '---') {
    const end = lines.findIndex((l, k) => k > 0 && l.trimEnd() === '---');
    if (end > 0) i = end + 1;
  }
  while (i < lines.length && (lines[i].trim() === '' || lines[i].startsWith('#'))) i++;
  for (; i < lines.length && DIRECTIVE.test(lines[i]); i++) {
    if (i + 1 < lines.length && lines[i + 1].trim() !== '') lines[i] = `${lines[i].trimEnd()}\\`;
  }
  return lines.join('\n');
}
