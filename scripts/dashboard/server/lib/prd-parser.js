/**
 * PRD markdown parser utilities -- pure, side-effect-free functions.
 *
 * Extracted from ralph-loop-service.js so they can be imported by the
 * route layer and any future modules without pulling in the full service.
 *
 * NOTE: The engine parser in scripts/ralph/ralph.ts is the AUTHORITATIVE
 * parser for story execution. This one is the simpler SERVICE-LAYER parser
 * used for counts and dashboard display (it does not parse the Review: field).
 */

/**
 * Parse a PRD markdown file and extract stories with checkbox status.
 * @param {string} content - PRD markdown content (LF or CRLF)
 * @returns {Array<{id: string, title: string, priority: number, complete: boolean, checkboxes: Array}>}
 */
export function parsePrd(content) {
  const stories = [];
  const storyRegex = /^###\s+(US-[\w-]+):\s*(.+?)(?:\s*\[Priority:\s*(\d+)\])?$/gm;
  let match;

  while ((match = storyRegex.exec(content)) !== null) {
    const id = match[1];
    const title = match[2].trim();
    const priority = parseInt(match[3] || '99', 10);

    // Find checkboxes between this story header and the next ### or end of file.
    // indexOf('\n### ') correctly locates CRLF boundaries too because '\r\n### '
    // contains '\n### ' as a substring -- no explicit CRLF normalization needed.
    const startIdx = match.index + match[0].length;
    const nextStoryMatch = content.indexOf('\n### ', startIdx);
    const section = nextStoryMatch !== -1
      ? content.slice(startIdx, nextStoryMatch)
      : content.slice(startIdx);

    const checkboxes = [];
    const cbRegex = /- \[([ xX])\]\s*(.+)/g;
    let cbMatch;
    while ((cbMatch = cbRegex.exec(section)) !== null) {
      checkboxes.push({
        text: cbMatch[2].trim(),
        checked: cbMatch[1].toLowerCase() === 'x',
      });
    }

    const complete = checkboxes.length > 0 && checkboxes.every(cb => cb.checked);

    stories.push({ id, title, priority, complete, checkboxes });
  }

  return stories;
}

/**
 * Parse ## sections from markdown content, handling code-block masking.
 * Used by getEvolve() to extract named sections.
 * @param {string} content - Markdown content
 * @returns {Record<string, string>} Map of section name -> trimmed content
 */
export function parseMarkdownSections(content) {
  // Mask ## inside code blocks to avoid false section splits
  const masked = content.replace(/```[\s\S]*?```/g, block =>
    block.replace(/\n## /g, '\n#_ ')
  );
  const sectionRegex = /^## (\w[\w ]*)/gm;
  const matches = [];
  let match;
  while ((match = sectionRegex.exec(masked)) !== null) {
    matches.push({ name: match[1].trim(), start: match.index + match[0].length });
  }
  /** @type {Record<string, string>} */
  const sections = {};
  for (let i = 0; i < matches.length; i++) {
    const end = i + 1 < matches.length
      ? matches[i + 1].start - matches[i + 1].name.length - 3
      : masked.length;
    // Unmask when extracting
    sections[matches[i].name] = masked.slice(matches[i].start, end).trim()
      .replace(/\n#_ /g, '\n## ');
  }
  return sections;
}

/**
 * Count stories done/total from PRD content.
 * @param {string} prdContent - PRD markdown content
 * @returns {{ storiesTotal: number, storiesDone: number }}
 */
export function countStories(prdContent) {
  const stories = parsePrd(prdContent);
  return {
    storiesTotal: stories.length,
    storiesDone: stories.filter(s => s.complete).length,
  };
}
