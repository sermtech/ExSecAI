/**
 * Browser token scanner for the single supported draft edit: the Board-action
 * `forEach` concurrency literal (integer 1..10).
 *
 * This scanner is the SOLE browser definition site for locating the literal.
 * It is escape-aware (comments, strings, templates with ${} nesting, balanced
 * argument splitting, trailing commas) and reports source locations so every
 * refusal carries a reason. It must NEVER drift from real TypeScript parsing:
 * test/ast-crosscheck.test.ts pins it to the node-side oracle parser on the
 * base and an edited source, asserting identical value and byte range.
 *
 * Scope discipline: it finds exactly one forEach call whose second argument is
 * the literal "research" and whose options object has exactly one concurrency
 * property that is a numeric literal. Anything else (absent, ambiguous,
 * dynamic, malformed) is refused with a reason, never silently rewritten.
 */

export interface DraftEditResult {
  source: string;
  previousConcurrency: number;
  concurrency: number;
  sourceStart: number;
  sourceEnd: number;
}

interface Located {
  start: number;
  end: number;
}

interface Token {
  kind: "code" | "string" | "template" | "comment";
  start: number;
  end: number;
}

/** Split source into code/string/template/comment tokens, escape-aware. */
function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const length = source.length;
  let codeStart = 0;

  function flushCode(until: number): void {
    if (until > codeStart) {
      tokens.push({ kind: "code", start: codeStart, end: until });
    }
  }

  while (i < length) {
    const char = source[i];
    const next = source[i + 1];

    if (char === "/" && next === "/") {
      flushCode(i);
      const start = i;
      i += 2;
      while (i < length && source[i] !== "\n") i += 1;
      tokens.push({ kind: "comment", start, end: i });
      codeStart = i;
      continue;
    }

    if (char === "/" && next === "*") {
      flushCode(i);
      const start = i;
      i += 2;
      while (i < length && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
      i = Math.min(i + 2, length);
      tokens.push({ kind: "comment", start, end: i });
      codeStart = i;
      continue;
    }

    if (char === "`") {
      flushCode(i);
      const start = i;
      i += 1;
      let depth = 0;
      while (i < length) {
        const c = source[i];
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === "`" && depth === 0) {
          i += 1;
          break;
        }
        if (c === "$" && source[i + 1] === "{") {
          depth += 1;
          i += 2;
          continue;
        }
        if (c === "}" && depth > 0) {
          depth -= 1;
          i += 1;
          continue;
        }
        i += 1;
      }
      tokens.push({ kind: "template", start, end: i });
      codeStart = i;
      continue;
    }

    if (char === '"' || char === "'") {
      flushCode(i);
      const quote = char;
      const start = i;
      i += 1;
      while (i < length) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      tokens.push({ kind: "string", start, end: i });
      codeStart = i;
      continue;
    }

    i += 1;
  }
  flushCode(length);
  return tokens;
}

/**
 * Find the byte offset of the call's argument-list open paren index in the
 * ORIGINAL source (a paren inside a comment or string must never count).
 */
function findCallOpenParen(source: string, tokens: Token[], callToken: Token): number | undefined {
  for (let offset = callToken.start; offset < callToken.end; offset += 1) {
    if (source[offset] === "(") return offset;
  }
  return undefined;
}

/** Find the matching close paren from an open paren offset, skipping strings/templates/comments. */
function findCloseParen(source: string, tokens: Token[], open: number): number | undefined {
  let depth = 0;
  let reading = true;
  for (const token of tokens) {
    if (token.end <= open) continue;
    if (token.start >= source.length) break;
    if (token.kind !== "code") continue;
    if (token.start < open) {
      // partial: the open paren is inside this token; start scanning from open+1
      for (let offset = Math.max(token.start, open + 1); offset < token.end; offset += 1) {
        const char = source[offset];
        if (char === "(" || char === "[" || char === "{") depth += 1;
        if (char === ")" || char === "]" || char === "}") {
          if (depth === 0) return offset;
          depth -= 1;
        }
      }
      continue;
    }
    for (let offset = token.start; offset < token.end; offset += 1) {
      const char = source[offset];
      if (char === "(" || char === "[" || char === "{") depth += 1;
      if (char === ")" || char === "]" || char === "}") {
        if (depth === 0) return offset;
        depth -= 1;
      }
    }
  }
  void reading;
  return undefined;
}

/** Split the argument slice (raw text between parens) at top-level commas. */
function splitTopLevelArguments(
  source: string,
  tokens: Token[],
  sliceStart: number,
  sliceEnd: number,
): Array<{ text: string; start: number }> {
  const segments: Array<{ text: string; start: number }> = [];
  let depth = 0;
  let segmentStart = sliceStart;

  function push(end: number): void {
    const raw = source.slice(segmentStart, end);
    const leading = raw.length - raw.trimStart().length;
    segments.push({ text: raw.trim(), start: segmentStart + leading });
    segmentStart = end + 1;
  }

  for (const token of tokens) {
    if (token.end <= sliceStart) continue;
    if (token.start >= sliceEnd) break;

    if (token.kind !== "code") continue;

    const from = Math.max(token.start, sliceStart);
    const to = Math.min(token.end, sliceEnd);
    for (let offset = from; offset < to; offset += 1) {
      const char = source[offset];
      if (char === "(" || char === "[" || char === "{") depth += 1;
      if (char === ")" || char === "]" || char === "}") depth -= 1;
      if (char === "," && depth === 0) push(offset);
    }
  }
  {
    const raw = source.slice(segmentStart, sliceEnd);
    const leading = raw.length - raw.trimStart().length;
    segments.push({ text: raw.trim(), start: segmentStart + leading });
  }
  // a trailing comma at depth 0 yields a phantom empty final segment; drop it
  while (segments.length > 0 && segments[segments.length - 1].text === "") {
    segments.pop();
  }
  return segments;
}

interface ResearchConcurrencyCall {
  literal: Located;
  value: number;
  optionsText: string;
}

/** Locate the research concurrency literal within one forEach call. */
function inspectForEachCall(
  source: string,
  tokens: Token[],
  callToken: Token,
): ResearchConcurrencyCall {
  const open = findCallOpenParen(source, tokens, callToken);
  if (open === undefined) throw new Error("forEach call has no argument list");
  const close = findCloseParen(source, tokens, open);
  if (close === undefined) throw new Error("forEach call has no closing parenthesis");

  const args = splitTopLevelArguments(source, tokens, open + 1, close);
  // args[0] is the step handle, args[1] is the id string literal
  const idText = (args[1]?.text ?? "").trim();
  if (idText !== "\"research\"") {
    throw new Error("only the research forEach may be edited");
  }

  const options = args[args.length - 1];
  const optionsText = options.text.trim();
  if (!optionsText.startsWith("{")) {
    throw new Error("forEach options must be an object literal");
  }

  const propertyIndex = optionsText.indexOf("concurrency");
  if (propertyIndex < 0) {
    throw new Error("forEach options are missing the concurrency property");
  }
  const rest = optionsText.slice(propertyIndex + "concurrency".length);
  const valueMatch = rest.match(/^\s*:\s*(-?\d+(?:\.\d+)?)/);
  if (!valueMatch) {
    throw new Error("concurrency must be a numeric literal");
  }
  const value = Number(valueMatch[1]);
  if (!Number.isInteger(value) || value < 1 || value > 10) {
    throw new Error("concurrency must be an integer from 1 through 10");
  }
  const firstIndex = optionsText.indexOf("concurrency");
  const hasSecond = optionsText.indexOf("concurrency", firstIndex + "concurrency".length) >= 0;
  if (hasSecond) {
    throw new Error("Expected exactly one concurrency property in the research forEach options");
  }
  const colonOffset = optionsText.indexOf(":", propertyIndex);
  const literalStart = optionsText.indexOf(valueMatch[1], colonOffset);
  // options.start already points at the trimmed text's first non-space char
  const valueOffset = options.start + literalStart;

  return {
    literal: { start: valueOffset, end: valueOffset + valueMatch[1].length },
    value,
    optionsText,
  };
}

function findResearchConcurrency(source: string): ResearchConcurrencyCall {
  const tokens = tokenize(source);

  // every code token containing a forEach identifier
  const candidateCalls: Token[] = [];
  for (const token of tokens) {
    if (token.kind !== "code") continue;
    const identifierIndex = token.start === undefined ? -1 : -1;
    void identifierIndex;
    const text = source.slice(token.start, token.end);
    let searchFrom = 0;
    while (true) {
      const index = text.indexOf("forEach", searchFrom);
      if (index < 0) break;
      // identifier boundary: previous char not an identifier char
      const before = index === 0 ? "" : text[index - 1];
      const after = text[index + "forEach".length];
      if (!/[A-Za-z0-9_$]/.test(before) && after === "(") {
        candidateCalls.push(token);
      }
      searchFrom = index + "forEach".length;
    }
  }

  if (candidateCalls.length === 0) {
    throw new Error("Source contains no forEach calls");
  }

  const researchCalls: ResearchConcurrencyCall[] = [];
  for (const call of candidateCalls) {
    try {
      researchCalls.push(inspectForEachCall(source, tokens, call));
    } catch (error) {
      if (!(error instanceof Error) || !/only the research forEach may be edited/.test(error.message)) throw error;
    }
  }

  if (researchCalls.length !== 1) {
    throw new Error("Expected exactly one literal research concurrency property");
  }
  return researchCalls[0];
}

export function updateResearchConcurrency(source: string, concurrency: number): DraftEditResult {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 10) {
    throw new Error("Research concurrency must be an integer from 1 through 10");
  }

  const { literal, value } = findResearchConcurrency(source);

  const updated = `${source.slice(0, literal.start)}${concurrency}${source.slice(literal.end)}`;
  // re-parse the edited source: a malformed splice must refuse, never ship
  findResearchConcurrency(updated);

  return {
    source: updated,
    previousConcurrency: value,
    concurrency,
    sourceStart: literal.start,
    sourceEnd: literal.start + String(concurrency).length,
  };
}
