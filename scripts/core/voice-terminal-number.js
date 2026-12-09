/**
 * "terminal N": pick ONE terminal of the project on screen by voice
 * (docs/plans/2026-11-19-voice-terminal-routing.md). Terminal N is the Nth LIVE
 * terminal of that project in creation order (the manager's `list()` order), so
 * the number does not depend on the global name counter ("T53"). A stopped
 * terminal is skipped; a new or closed terminal shifts the numbers after it.
 *
 * Pure, and the project-key function is passed in, so the route (which sends a
 * terminal of a deleted workspace to General) and the client read one rule.
 */
import { NUMBER_WORDS } from './voice-chat-number.js';

/**
 * A spoken terminal number: digits or ONE number word, after an optional
 * "terminal " and "number ". Anything else (a name, a number plus more words)
 * is null.
 * @param {string} spoken
 * @returns {number | null}
 */
export function parseTerminalNumber(spoken) {
  const bare = String(spoken ?? '').trim().toLowerCase()
    .replace(/^terminal\s+/, '')
    .replace(/^number\s+/, '');
  if (/^\d+$/.test(bare)) return Number(bare);
  return Object.hasOwn(NUMBER_WORDS, bare) ? NUMBER_WORDS[bare] : null;
}

/**
 * A project's live terminals as voice numbers them.
 * @param {readonly {id: string, alive?: boolean}[]} rows terminal rows in creation order
 * @param {string} projectKey
 * @param {(row: any) => string} keyOf the project key of a row
 * @returns {Array<{id: string, number: number}>}
 */
export function numberTerminals(rows, projectKey, keyOf) {
  return rows
    .filter((r) => r.alive === true && keyOf(r) === projectKey)
    .map((r, i) => ({ id: r.id, number: i + 1 }));
}

/**
 * The terminal a spoken number names, or a refusal saying how many there are.
 * Never a fallback to another terminal: a wrong number reaching some other
 * terminal is the misroute this exists to avoid.
 * @param {readonly {id: string, alive?: boolean}[]} rows
 * @param {string} projectKey
 * @param {number} n
 * @param {(row: any) => string} keyOf
 * @returns {{id: string, number: number} | {error: 'out_of_range', count: number}}
 */
export function terminalByNumber(rows, projectKey, n, keyOf) {
  const numbered = numberTerminals(rows, projectKey, keyOf);
  const hit = Number.isInteger(n) && n >= 1 ? numbered[n - 1] : undefined;
  return hit ?? { error: 'out_of_range', count: numbered.length };
}

/**
 * The spoken and shown refusal: "There is no terminal 5. This project has
 * terminals 1 to 2."
 * @param {number} n the number spoken
 * @param {number} count the project's live terminals
 */
export function terminalCountLine(n, count) {
  let has = `terminals 1 to ${count}`;
  if (count === 0) has = 'no terminals';
  else if (count === 1) has = '1 terminal';
  return `There is no terminal ${n}. This project has ${has}.`;
}
