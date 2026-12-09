/**
 * Conservative rule-based text normalization for TTS.
 * Goal: remove formatting noise (markdown, arrows, raw URLs, symbol clutter)
 * while preserving the underlying meaning of the message.
 */

/** Hard cap on input length. 30+ sequential global regexes run on the MAIN
 *  thread; unbounded input stalls the event loop (LLM streaming, WS I/O). */
export const MAX_TTS_INPUT_CHARS = 20000;

export function normalizeTextForTts(input) {
  if (!input || typeof input !== 'string') return '';

  if (input.length > MAX_TTS_INPUT_CHARS) {
    console.warn(`[TTS] Input ${input.length} chars exceeds cap ${MAX_TTS_INPUT_CHARS}; truncating`);
    input = input.slice(0, MAX_TTS_INPUT_CHARS);
  }

  let text = input;

  // Markdown links: [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1');

  // Raw URLs -> link
  text = text.replace(/https?:\/\/\S+/g, 'link');

  // Remove fenced code blocks entirely
  text = text.replace(/```[\s\S]*?```/g, ' ');

  // Inline code markers
  text = text.replace(/`([^`]+)`/g, '$1');

  // Headings at line start: ## Title -> Title
  text = text.replace(/^[ \t]*#{1,6}[ \t]+/gm, '');

  // Bullets at line start: * item / - item / + item -> item
  text = text.replace(/^[ \t]*[-*+][ \t]+/gm, '');

  // Remove markdown emphasis markers while preserving words
  text = text.replace(/(\*\*|__)(.*?)\1/g, '$2');
  text = text.replace(/(^|\W)(\*|_)([^*_]+)(\2)(?=\W|$)/g, '$1$3');

  // Arrow-like symbols -> comma pause; repeated chevrons are usually formatting noise
  text = text.replace(/[ \t]*(?:→|⇒|➜|➝|⟶|⟹|=>|->)[ \t]*/g, ', ');
  text = text.replace(/[ \t]*(?:>>>|>>)[ \t]*/g, ' ');

  // Strip markdown separator rows and turn table pipes into spoken pauses
  text = text.replace(/^[ \t]*\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*$/gm, ' ');
  text = text.replace(/[ \t]*\|[ \t]*/g, ', ');

  // Common natural-language symbol expansions
  text = text.replace(/\band\/or\b/gi, 'and or');
  text = text.replace(/\byes\/no\b/gi, 'yes or no');
  text = text.replace(/\b([A-Za-z]+)\/([A-Za-z]+)\b/g, '$1 or $2');
  text = text.replace(/\s&\s/g, ' and ');

  // Remove common emoji / pictographic symbols that sound noisy in TTS
  text = text.replace(/[\p{Extended_Pictographic}\uFE0F]/gu, ' ');

  // Remove leftover standalone markdown marker clutter
  text = text.replace(/[~*_#]{2,}/g, ' ');
  text = text.replace(/(^|\s)[*_#~]+(?=\s|$)/g, ' ');

  // Normalize comma spacing and collapse duplicates
  text = text.replace(/[ \t]*,[ \t]*/g, ', ');
  text = text.replace(/(?:,\s*){2,}/g, ', ');
  text = text.replace(/^,\s*|,\s*$/g, '');

  // Collapse whitespace
  text = text.replace(/\s+/g, ' ');

  // Remove spaces before punctuation
  text = text.replace(/\s+([.,!?;:])/g, '$1');

  return text.trim();
}
