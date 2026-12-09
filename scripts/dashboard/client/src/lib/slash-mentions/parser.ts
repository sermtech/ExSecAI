export interface ParseResult {
  active: boolean;
  trigger: '/' | '@' | null;
  fragment: string;
  argFragment: string | null;
  resolvedCommand: string | null;
  resolvedMentionType: string | null;
  mentionValueFragment: string | null;
  triggerStart: number;
}

const INACTIVE: ParseResult = {
  active: false,
  trigger: null,
  fragment: '',
  argFragment: null,
  resolvedCommand: null,
  resolvedMentionType: null,
  mentionValueFragment: null,
  triggerStart: -1,
};

export function parse(
  input: string,
  cursor: number,
  commands: string[],
  mentionTypes: string[],
): ParseResult {
  if (!input || cursor <= 0) return INACTIVE;

  // Check for slash command: `/` only at position 0
  if (input[0] === '/') {
    const textAfterSlash = input.slice(1, cursor);
    const spaceIdx = textAfterSlash.indexOf(' ');

    if (spaceIdx === -1) {
      // No space yet: user is typing the command name
      const fragment = textAfterSlash;
      const matches = commands.filter((c) => c.startsWith(fragment));
      return {
        active: true,
        trigger: '/',
        fragment,
        argFragment: null,
        resolvedCommand: matches.length === 1 ? matches[0] : null,
        resolvedMentionType: null,
        mentionValueFragment: null,
        triggerStart: 0,
      };
    }

    // Space found: check if we have a resolved command with args
    const cmdName = textAfterSlash.slice(0, spaceIdx);
    if (commands.includes(cmdName)) {
      const argFragment = textAfterSlash.slice(spaceIdx + 1);
      return {
        active: true,
        trigger: '/',
        fragment: cmdName,
        argFragment,
        resolvedCommand: cmdName,
        resolvedMentionType: null,
        mentionValueFragment: null,
        triggerStart: 0,
      };
    }

    return INACTIVE;
  }

  // Check for @ mention: scan backward from cursor to find nearest `@`
  let atPos = -1;
  for (let i = cursor - 1; i >= 0; i--) {
    const ch = input[i];
    if (ch === '@') {
      // Valid if at position 0 or preceded by whitespace
      if (i === 0 || /\s/.test(input[i - 1])) {
        atPos = i;
      }
      break;
    }
    // Stop scanning if we hit whitespace (no @ in this word)
    if (/\s/.test(ch)) break;
  }

  if (atPos === -1) return INACTIVE;

  const afterAt = input.slice(atPos + 1, cursor);
  const colonIdx = afterAt.indexOf(':');

  if (colonIdx === -1) {
    // No colon: user is typing the mention type prefix
    return {
      active: true,
      trigger: '@',
      fragment: afterAt,
      argFragment: null,
      resolvedCommand: null,
      resolvedMentionType: null,
      mentionValueFragment: null,
      triggerStart: atPos,
    };
  }

  // Colon found: check if prefix matches a mention type
  const prefix = afterAt.slice(0, colonIdx);
  if (mentionTypes.includes(prefix)) {
    const valueFragment = afterAt.slice(colonIdx + 1);
    return {
      active: true,
      trigger: '@',
      fragment: prefix,
      argFragment: null,
      resolvedCommand: null,
      resolvedMentionType: prefix,
      mentionValueFragment: valueFragment,
      triggerStart: atPos,
    };
  }

  return INACTIVE;
}
