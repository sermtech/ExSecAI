/**
 * Convert markdown-ish text to Telegram-safe HTML.
 *
 * Telegram Bot API supports a limited subset of HTML:
 *   <b>, <i>, <s>, <u>, <code>, <pre>, <a href="">, <tg-spoiler>
 *
 * Strategy:
 *   1. Escape HTML entities first (&, <, >)
 *   2. Convert markdown syntax to Telegram HTML tags
 *   3. Return the result.  If conversion fails, return escaped plain text.
 *
 * @module telegram-formatter
 */

/**
 * Escape characters that are special in HTML.
 * @param {string} text
 * @returns {string}
 */
export function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Convert markdown text to Telegram-safe HTML.
 *
 * Handles (in order):
 *   - Fenced code blocks (```lang\n...\n```)
 *   - Inline code (`...`)
 *   - Bold (**...**)
 *   - Italic (*...* or _..._) -- but not inside words for underscore
 *   - Strikethrough (~~...~~)
 *   - Links [text](url)
 *   - Headings (# ... ) -> bold text
 *
 * @param {string} markdown
 * @returns {string} Telegram HTML
 */
export function markdownToTelegramHtml(markdown) {
  if (!markdown) return '';

  try {
    return convertMarkdown(markdown);
  } catch {
    // Fallback: return escaped plain text
    return escapeHtml(markdown);
  }
}

/**
 * Internal conversion logic.
 * @param {string} md
 * @returns {string}
 */
function convertMarkdown(md) {
  // Phase 1: Extract fenced code blocks and inline code to protect them
  // from further processing. Replace with placeholders.
  const codeBlocks = [];

  // Fenced code blocks: ```lang\n...\n```
  let result = md.replace(/```(\w*)\n([\s\S]*?)```/g, (_match, lang, code) => {
    const idx = codeBlocks.length;
    const escaped = escapeHtml(code.replace(/\n$/, '')); // trim trailing newline
    if (lang) {
      codeBlocks.push(`<pre><code class="language-${escapeHtml(lang)}">${escaped}</code></pre>`);
    } else {
      codeBlocks.push(`<pre>${escaped}</pre>`);
    }
    return `\x00CODE${idx}\x00`;
  });

  // Inline code: `...`
  result = result.replace(/`([^`\n]+)`/g, (_match, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<code>${escapeHtml(code)}</code>`);
    return `\x00CODE${idx}\x00`;
  });

  // Phase 2: Escape remaining HTML entities
  result = escapeHtml(result);

  // Phase 3: Convert markdown syntax to HTML

  // Headings: lines starting with # -> bold
  result = result.replace(/^(#{1,6})\s+(.+)$/gm, (_match, _hashes, text) => {
    return `<b>${text}</b>`;
  });

  // Links: [text](url) -- only allow http/https URLs, escape for HTML attribute
  result = result.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, text, url) => {
    // Only allow http/https URLs (block javascript:, data:, etc.)
    if (!/^https?:\/\//i.test(url)) {
      return text;
    }
    const safeUrl = url.replace(/&amp;/g, '&amp;').replace(/"/g, '&quot;');
    return `<a href="${safeUrl}">${text}</a>`;
  });

  // Bold: **text** or __text__
  result = result.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  result = result.replace(/__(.+?)__/g, '<b>$1</b>');

  // Strikethrough: ~~text~~
  result = result.replace(/~~(.+?)~~/g, '<s>$1</s>');

  // Italic: *text* (but not ** which is bold)
  // Use negative lookbehind/lookahead to avoid matching inside bold
  result = result.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '<i>$1</i>');

  // Italic: _text_ (not inside words)
  result = result.replace(/(?<!\w)_([^_\n]+)_(?!\w)/g, '<i>$1</i>');

  // Horizontal rules: --- or *** or ___ on their own line
  result = result.replace(/^[-*_]{3,}$/gm, '---');

  // Unordered list items: - item or * item -> bullet
  result = result.replace(/^[\t ]*[-*]\s+/gm, '- ');

  // Ordered list items: 1. item -> keep as-is (plain text numbers)
  // (Telegram doesn't support list HTML, so we keep the text)

  // Phase 4: Restore code blocks
  result = result.replace(/\x00CODE(\d+)\x00/g, (_match, idx) => {
    return codeBlocks[Number(idx)];
  });

  return result;
}

/**
 * Send a message via the Telegram bot API with HTML formatting.
 * Falls back to plain text if Telegram rejects the HTML.
 *
 * @param {import('grammy').Bot} bot
 * @param {number|string} chatId
 * @param {string} markdown - the markdown text to send
 * @param {object} [options] - additional sendMessage options (reply_to_message_id, etc.)
 * @returns {Promise<import('grammy').Message>}
 */
export async function sendFormattedMessage(bot, chatId, markdown, options = {}) {
  if (!markdown || !markdown.trim()) return null;

  const html = markdownToTelegramHtml(markdown);

  try {
    return await bot.api.sendMessage(chatId, html, {
      parse_mode: 'HTML',
      ...options,
    });
  } catch (err) {
    // If Telegram rejects the HTML (parse error), retry as plain text
    if (err.description && err.description.includes("can't parse")) {
      console.warn('[Telegram] HTML parse failed, falling back to plain text:', err.description);
      return await bot.api.sendMessage(chatId, escapeHtml(markdown), options);
    }
    throw err;
  }
}

/**
 * Edit a sent message's text with the same HTML-then-plain path as
 * `sendFormattedMessage`, so the edited message renders like the original.
 *
 * @param {import('grammy').Bot} bot
 * @param {number|string} chatId
 * @param {number} messageId
 * @param {string} markdown
 * @param {object} [options] - additional editMessageText options (reply_markup, ...)
 */
export async function editFormattedMessage(bot, chatId, messageId, markdown, options = {}) {
  const html = markdownToTelegramHtml(markdown);
  try {
    return await bot.api.editMessageText(chatId, messageId, html, { parse_mode: 'HTML', ...options });
  } catch (err) {
    if (err.description && err.description.includes("can't parse")) {
      console.warn('[Telegram] HTML parse failed on edit, sending plain text:', err.description);
      // No parse_mode, so the raw text is shown as-is (escaping it would show &amp;).
      return await bot.api.editMessageText(chatId, messageId, markdown, options);
    }
    throw err;
  }
}
