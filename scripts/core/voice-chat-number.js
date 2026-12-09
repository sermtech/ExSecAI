/**
 * "chat N": pick ONE chat of a rostered workspace agent by voice (2026-11-07,
 * Option A of the voice chat-select report). "agent anita chat two, fix the
 * login" sends "fix the login" to Anita's chat 2; "switch to anita chat two"
 * shows it. A bare address keeps the picker rule (lib/workspace-chat.ts).
 *
 * The numbering is chat id, NEWEST first: chat 1 is the most recently created
 * unarchived chat. Workspace chat ids are `ac-<base36 ms>-<rand>` for Pi and
 * Claude Code alike (agent-store.js#generateId; the ms part is 8 characters
 * until 2059, so string order is time order), so a reply never moves a number.
 * A new chat or an archive shifts the numbers; the badge shows them live.
 *
 * Pure and view-free, so the server-side finalize, the client delivery and the
 * navigator badge all read the same rule.
 */

/**
 * Spoken number words, one word each. ONE table: the terminal voice-target
 * route ("switch terminal three" -> T3) reads it too. A compound ("thirty
 * eight") is a tens word plus a unit, put together by parseChatNumber.
 */
export const NUMBER_WORDS = Object.freeze({
  one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
});

/**
 * What the recogniser writes for a small number. Accepted ONLY as the whole
 * number right after the word "chat", and only when nothing but the end, a
 * comma or sentence punctuation follows ("chat to", "chat for, deploy"):
 * "chat to me about it" is a sentence for the default chat. After a tens word
 * ("twenty for", how the recogniser writes "twenty four") it is ambiguous and
 * refuses as 0.
 */
export const CHAT_NUMBER_HOMOPHONES = Object.freeze({ to: 2, too: 2, for: 4, won: 1, ate: 8 });

const SEP = '[\\s,;:.!?-]';
const HEAD = new RegExp(`^chat${SEP}+(?:number${SEP}+)?(\\p{L}+|\\d+)`, 'iu');
// The unit of "thirty eight" / "thirty-eight": a space or hyphen only, so a
// comma ends the number ("chat twenty, one more thing" is chat 20).
const UNIT = /^[\s-]+(\p{L}+)(?![\p{L}\p{N}])/u;
// What may follow a number: the end, whitespace, a comma or sentence
// punctuation. An apostrophe or a hyphen-joined word ("won't", "to-do",
// "two's") means the token is a word, not a number.
const NUMBER_END = /^(?:$|[\s,;:.!?])/u;
// What may follow a homophone: the end or a clause break, never a next word.
const HOMOPHONE_END = /^\s*(?:$|[,;:.!?])/u;
const MULTIPLIERS = Object.freeze({ hundred: 100, thousand: 1000 });

const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : undefined);

/**
 * A payload that OPENS with "chat N": the number and the words after it.
 * Null when it does not, so the payload goes through untouched. N is digits of
 * any size or words up to 99 ("one hundred" = 100, "two thousand" = 2000). The
 * number is returned even when no chat has it -- chatByNumber refuses it,
 * loudly, rather than a "chat 50" silently becoming part of the message. A
 * spoken number that is not one clean number ("twelve one", "one hundred
 * twenty") is returned as 0, which no chat has, so it refuses instead of
 * taking its first word.
 * @param {string} text the payload after the call phrase
 * @param {{homophones?: boolean}} [opts] homophones: false = only a digit or a
 *   number word counts (a bound wake word has no spoken address before "chat",
 *   so "chat to me about it" is a sentence)
 * @returns {{number: number, rest: string} | null}
 */
export function parseChatNumber(text, { homophones = true } = {}) {
  const subject = typeof text === 'string' ? text.trim() : '';
  const m = HEAD.exec(subject);
  if (!m) return null;
  const token = m[1].toLowerCase();
  const digits = /^\d+$/.test(token);
  let number;
  if (digits) number = Number(token);
  else if (token === 'zero') number = 0;
  else number = own(NUMBER_WORDS, token) ?? (homophones ? own(CHAT_NUMBER_HOMOPHONES, token) : undefined);
  if (number === undefined) return null;
  let end = m[0].length;
  const homophone = !digits && own(NUMBER_WORDS, token) === undefined && token !== 'zero';
  if (homophone && !HOMOPHONE_END.test(subject.slice(end))) return null;
  const spokenWord = !digits && own(NUMBER_WORDS, token) !== undefined;
  if (spokenWord && number >= 20 && number % 10 === 0) {
    const u = UNIT.exec(subject.slice(end));
    const word = u ? u[1].toLowerCase() : '';
    const unit = own(NUMBER_WORDS, word);
    if (u && unit !== undefined && unit <= 9) {
      number += unit;
      end += u[0].length;
    } else if (u && own(CHAT_NUMBER_HOMOPHONES, word) !== undefined && NUMBER_END.test(subject.slice(end + u[0].length))) {
      number = 0;
      end += u[0].length;
    }
  }
  if (!NUMBER_END.test(subject.slice(end))) return null;
  if (spokenWord) {
    // One clean number or a refusal: "hundred" / "thousand" after a single digit
    // word multiplies it; any other number word that did not join the number
    // above makes it 0, and the whole run is swallowed so none of it leaks into
    // the message.
    const nextNumberWord = () => {
      const n = UNIT.exec(subject.slice(end));
      const word = n ? n[1].toLowerCase() : '';
      const isNumber = own(NUMBER_WORDS, word) !== undefined || own(MULTIPLIERS, word) !== undefined;
      return { length: n ? n[0].length : 0, word, isNumber };
    };
    let next = nextNumberWord();
    if (own(MULTIPLIERS, next.word) !== undefined && number <= 9) {
      number *= MULTIPLIERS[next.word];
      end += next.length;
      if (!NUMBER_END.test(subject.slice(end))) return null;
      next = nextNumberWord();
    }
    if (next.isNumber) {
      number = 0;
      for (; next.isNumber; next = nextNumberWord()) end += next.length;
    }
  }
  const rest = subject.slice(end).replace(new RegExp(`^${SEP}+`, 'u'), '').trim();
  return { number, rest };
}

/**
 * A workspace's chats as voice numbers them: unarchived, by id, newest first.
 * @template {{id: string, archived?: boolean}} C
 * @param {readonly C[]} chats
 * @returns {Array<{id: string, number: number}>}
 */
export function numberChats(chats) {
  return chats
    .filter((c) => !c.archived)
    .map((c) => c.id)
    .sort()
    .reverse()
    .map((id, i) => ({ id, number: i + 1 }));
}

/**
 * The chat a spoken number names, or a refusal saying how many there are.
 * Every number numberChats hands out is accepted; anything else refuses. Never
 * a fallback to the default chat: a wrong number reaching some other chat is
 * the misroute this exists to avoid.
 * @param {readonly {id: string, archived?: boolean}[]} chats
 * @param {number} n
 * @returns {{chatId: string, number: number} | {error: 'out_of_range', count: number}}
 */
export function chatByNumber(chats, n) {
  const numbered = numberChats(chats);
  const hit = Number.isInteger(n) && n >= 1 ? numbered[n - 1] : undefined;
  return hit ? { chatId: hit.id, number: hit.number } : { error: 'out_of_range', count: numbered.length };
}

/**
 * The spoken and shown refusal, naming the real range: "There is no chat 50.
 * Church has chats 1 to 44." The agent's name is its call phrase without
 * "switch to" / "agent".
 * @param {string} phrase the matched row's phrase
 * @param {number} n the number spoken
 * @param {number} count the agent's unarchived chats
 */
export function chatCountLine(phrase, n, count) {
  const bare = String(phrase || '').trim().replace(/^switch to\s+/i, '').replace(/^agent\s+/i, '') || 'This agent';
  const name = bare.charAt(0).toUpperCase() + bare.slice(1);
  let has = `chats 1 to ${count}`;
  if (count === 0) has = 'no chats';
  else if (count === 1) has = '1 chat';
  return `There is no chat ${n}. ${name} has ${has}.`;
}
