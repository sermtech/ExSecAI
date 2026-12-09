/**
 * Fill a saved prompt's {{variable}} placeholders. A missing or EMPTY value
 * leaves its placeholder in place, so a skipped field stays visible in the
 * sent text instead of silently vanishing. The server's chat capability
 * (server/lib/capabilities/prompt.js#fillVariables) keeps its own copy.
 */
export function fillPromptVariables(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name: string) => values[name] || match);
}
