/**
 * Which node ids a split automation's `bodies.ts` defines, and on which lines.
 *
 * PARSED, NEVER IMPORTED. `automation-service.js` refuses to put the author's
 * code on the path to a page load, and so does this: the TypeScript compiler's
 * parser builds a syntax tree and executes nothing. It is also error-tolerant,
 * so a typo in one body still leaves every other body locatable -- the file is
 * how a broken body gets fixed.
 *
 * WHY A PARSER AND NOT A REGEX. The canvas used `bodyIdsIn`, a source-text regex,
 * and on the owner's only deployed automation it found 0 of 13 bodies: every
 * body there carries a doc comment, which the pattern did not allow for. The
 * inspector then reported that every step "carries no work". A regex over a
 * language with comments, strings and nesting is wrong in ways nobody sees.
 *
 * THE LOADER STILL DECIDES. This answers "where is each body, for a reader"; the
 * loader, by importing the module, answers "does this automation run". A shape
 * this cannot read statically (a spread, a computed key) is REPORTED as
 * `problem`, never guessed at.
 */

import ts from 'typescript';

/**
 * @param {string} source the text of `bodies.ts`
 * @param {string} fileName used only in the parser's diagnostics
 * @returns {{ bodies: {id: string, startLine: number, endLine: number}[], problem: string|null }}
 *   1-based inclusive line spans, in source order. `startLine` includes the
 *   body's leading doc comment.
 */
export function outlineBodies(source, fileName) {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

  const factory = defaultExportedFunction(sf);
  if (!factory) {
    return { bodies: [], problem: 'no default export of a function: bodies.ts must `export default (caps) => ({ ... })`' };
  }

  const map = returnedObjectLiteral(factory);
  if (!map) {
    return { bodies: [], problem: 'the default-exported factory does not return an object literal, so its body ids cannot be read from source' };
  }

  const bodies = [];
  const unreadable = [];
  for (const prop of map.properties) {
    const id = propertyId(prop);
    if (id === null) {
      unreadable.push(ts.isSpreadAssignment(prop) ? 'a spread' : 'a computed key');
      continue;
    }
    bodies.push({ id, startLine: lineOf(sf, leadingStart(sf, prop)), endLine: lineOf(sf, prop.getEnd()) });
  }

  return {
    bodies,
    problem: unreadable.length > 0
      ? `the bodies map contains ${unreadable.join(' and ')}; the ids it contributes are known only when the loader runs it`
      : null,
  };
}

/** `export default <function>` or `export default function ...`. */
function defaultExportedFunction(sf) {
  for (const stmt of sf.statements) {
    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      const expr = unwrap(stmt.expression);
      if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) return expr;
    }
    if (ts.isFunctionDeclaration(stmt)) {
      const mods = ts.getModifiers(stmt) ?? [];
      const isDefault = mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
      const isExport = mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      if (isDefault && isExport) return stmt;
    }
  }
  return null;
}

/**
 * The object literal the factory returns: its expression body, or a `return` at
 * the TOP LEVEL of its block. A nested function's return is a different
 * function's answer and is not looked into.
 */
function returnedObjectLiteral(fn) {
  if (!fn.body) return null;
  if (!ts.isBlock(fn.body)) {
    const expr = unwrap(fn.body);
    return ts.isObjectLiteralExpression(expr) ? expr : null;
  }
  for (const stmt of fn.body.statements) {
    if (ts.isReturnStatement(stmt) && stmt.expression) {
      const expr = unwrap(stmt.expression);
      if (ts.isObjectLiteralExpression(expr)) return expr;
    }
  }
  return null;
}

/** Strip parentheses and `as` / `satisfies` wrappers. */
function unwrap(expr) {
  let e = expr;
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression;
  return e;
}

/** A property's key as the executor will see it, or null when only running the code could tell. */
function propertyId(prop) {
  if (ts.isSpreadAssignment(prop)) return null;
  const name = prop.name;
  if (!name) return null;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  if (ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  return null;
}

/** Where the node starts INCLUDING its leading doc comment, not just its token. */
function leadingStart(sf, node) {
  const ranges = ts.getLeadingCommentRanges(sf.text, node.getFullStart()) ?? [];
  const doc = ranges.find((r) => sf.text.startsWith('/**', r.pos));
  return doc ? doc.pos : node.getStart(sf);
}

function lineOf(sf, pos) {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}
