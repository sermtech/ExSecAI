// Produces lesson blocks for a Lesson by running the workspace agent. Mirrors
// space-generator.js (stub parity: returns [] when no runAgentTurn dependency is
// injected). The route validates whatever this returns (via lesson-blocks.js
// validateBlock), so a parse failure surfaces there rather than being swallowed
// here. Blocks are NOT sandboxed here, so there is no trust resolution (widget
// and embed kinds are handled in Phase 4).

const BLOCK_HARD_CAP = 20;

// Tolerant fenced ```json ... ``` block extractor. Prose around the block is
// fine; no json block -> []; result is hard-capped at BLOCK_HARD_CAP.
export function parseBlocksBlock(text) {
  if (typeof text !== 'string') return [];
  const match = text.match(/```json\s*([\s\S]*?)```/);
  if (!match) return [];
  let parsed;
  try {
    parsed = JSON.parse(match[1]);
  } catch {
    return [];
  }
  const blocks = parsed && Array.isArray(parsed.blocks) ? parsed.blocks : [];
  return blocks.slice(0, BLOCK_HARD_CAP);
}

export function makeBlockGenerator(deps = {}) {
  return async function blockGenerator(ctx) {
    if (!deps.runAgentTurn) return [];

    const prompt = [
      'You are authoring blocks for a structured lesson in a personal learning dashboard.',
      'Each block is a small piece of lesson content of a fixed kind.',
      '',
      'Return ONLY a fenced json code block (no prose), shaped exactly like:',
      '```json',
      '{"blocks":[{"kind":"paragraph","text":"..."},{"kind":"heading","text":"...","level":2},{"kind":"keyterms","terms":[{"term":"..","def":".."}]},{"kind":"quiz","question":"..","options":[{"text":"..","correct":true},{"text":".."}]}]}',
      '```',
      'Allowed kinds and their fields:',
      '- paragraph { text }',
      '- heading { text, level? (2 or 3) }',
      '- callout { text, label? }',
      '- list { items: string[], ordered? }',
      '- keyterms { terms: [{ term, def }] }',
      '- image { src?, alt?, caption? }',
      '- video { src?, title?, duration? }',
      '- quiz { question, options: [{ text, correct? }], multi? }',
      '- flashcard { front, back }',
      'Rules:',
      '- Do NOT emit "widget" or "embed" blocks (those are sandboxed and handled elsewhere).',
      '- Make the set VARIED: mix explanatory, structural, and interactive blocks',
      '  (e.g. a heading, paragraphs, a key-terms list, a quiz, a flashcard). Do not repeat one format.',
      '',
      ctx.contextTable || '',
      '',
      `User request: ${ctx.prompt}`,
    ].join('\n');

    const text = await deps.runAgentTurn({
      workspaceDir: ctx.workspaceDir,
      prompt,
      model: ctx.model,
      agent: ctx.agent,
    });

    return parseBlocksBlock(text);
  };
}
