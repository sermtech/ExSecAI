/**
 * The wake-word HEAD CATALOG and what a configured `wake.words` map means.
 *
 * Every openWakeWord head -- the built-in "hey jarvis" and each head trained with the
 * exsecai-wake-train skill -- has one role, stored in voice.json `wake.words`:
 * 'general' (wake, then route by voice), `{ workspaceId }` (bound to one roster
 * target), or absent (off: not loaded, cannot fire). Spec:
 * docs/plans/2026-10-25-rebindable-wake-words.md.
 *
 * PURE: no fs, no network, so the client imports it through a lib re-export and the
 * server and the client can never disagree about what a role means.
 */

/** A head id: the trained model's file stem. Also the guard against path traversal. */
export const WAKE_HEAD_ID_RE = /^[a-z0-9_]{1,40}$/;

/**
 * The phrase a head listens for, by the exsecai-wake-train naming contract: the id
 * with underscores as spaces ("hey_phoenix" -> "hey phoenix").
 * @param {string} id
 */
export function phraseOfHeadId(id) {
  return String(id).replace(/_/g, ' ');
}

/**
 * Heads shipped with the code (public/models). `names` are the bare words that also
 * count as saying the wake word for the self-wake refusal -- measured for jarvis
 * (today's rule), not assumed for any trained head.
 */
export const BUILTIN_WAKE_HEADS = Object.freeze([
  Object.freeze({
    id: 'hey_jarvis',
    phrase: 'hey jarvis',
    names: Object.freeze(['jarvis']),
    url: '/models/hey_jarvis_v0.1.onnx',
    builtIn: true,
  }),
]);

/** Absence of `wake.words` means exactly today's behaviour: jarvis is the general word. */
export const DEFAULT_WAKE_WORDS = Object.freeze({ hey_jarvis: 'general' });

/**
 * The greeting a wake phrase may open with. It carries no identity -- "hey" opens
 * half the phrases anyone trains -- so the DISTINCTIVE part of a word is its phrase
 * without it, and that part is what the lead-in allowlist and a spoken "bind
 * phoenix" name. One definition: voice-routing.js builds its lead-in from it too.
 */
export const WAKE_GREETINGS = Object.freeze(['hey', 'hi', 'hello']);

/** A phrase's tokens with ONE leading greeting dropped ("hey big phoenix" -> big, phoenix). */
export function distinctiveTokens(phrase) {
  const tokens = String(phrase).trim().toLowerCase().split(/\s+/).filter(Boolean);
  return tokens.length > 1 && WAKE_GREETINGS.includes(tokens[0]) ? tokens.slice(1) : tokens;
}

/**
 * Apply a `wake.words` PATCH to stored words: per key, a role replaces, `null`
 * deletes (that word off). Absent stored words are the defaults. ONE definition of
 * the merge -- writeVoiceConfig and the client's config doubles both call it, so a
 * test's fake server cannot merge differently from the real one.
 *
 * @param {Record<string, unknown> | undefined} stored
 * @param {Record<string, unknown>} patch
 */
export function mergeWakeWords(stored, patch) {
  const words = { ...(stored || DEFAULT_WAKE_WORDS) };
  for (const [id, role] of Object.entries(patch || {})) {
    if (role === null) delete words[id];
    else words[id] = role;
  }
  return words;
}

/**
 * The role `words` gives head `id`: 'general', `{ workspaceId }`, or null (off).
 *
 * THROWS on any other stored value rather than reading it as off: a word whose
 * role cannot be read is a config the validator should have refused, and
 * guessing "off" would silently unload a word the owner believes is listening.
 *
 * @param {Record<string, unknown>} words - voice.json `wake.words`
 * @param {string} id
 * @returns {'general' | { workspaceId: string } | null}
 */
export function wakeRole(words, id) {
  const value = words ? words[id] : undefined;
  if (value === undefined || value === null) return null;
  if (value === 'general') return 'general';
  if (value && typeof value === 'object' && !Array.isArray(value)
      && typeof value.workspaceId === 'string' && value.workspaceId.trim()) {
    return { workspaceId: value.workspaceId };
  }
  throw new Error(`wake word "${id}" has no readable role: ${JSON.stringify(value)}`);
}

/**
 * The catalog entries `words` loads (role not null), in CATALOG order -- the order
 * the detector builds its sessions in, so it does not depend on key order in a
 * stored file.
 *
 * THROWS naming an id `words` gives a role but the catalog lacks: a word that is
 * configured and cannot load is a deaf word, and the owner must hear why.
 *
 * @param {Record<string, unknown>} words
 * @param {ReadonlyArray<{id: string}>} catalog
 */
export function loadedWakeHeads(words, catalog) {
  const known = new Set(catalog.map((h) => h.id));
  for (const id of Object.keys(words || {})) {
    if (wakeRole(words, id) !== null && !known.has(id)) {
      throw new Error(`wake word "${id}" is not installed`);
    }
  }
  return catalog.filter((h) => wakeRole(words, h.id) !== null);
}

/**
 * The catalog implied by `words` alone, for a caller with no disk scan (the config
 * validator, which is pure): built-in heads as shipped, every other id mapped by
 * the naming contract with NO names -- a bare name is a measured property of a
 * head (jarvis), never assumed for a trained one.
 */
function impliedCatalog(words) {
  return Object.keys(words || {}).map((id) => (
    BUILTIN_WAKE_HEADS.find((h) => h.id === id) || { id, phrase: phraseOfHeadId(id), names: [] }
  ));
}

/**
 * The wake vocabulary in force: the phrases the ENGINE listens for, each with the
 * bare names that also count as saying it. sherpa listens for `wake.phrases`
 * (and "jarvis" alone while "hey jarvis" is one, today's rule); openwakeword for
 * every loaded head. An unknown engine throws -- there is no default detector.
 */
function wakeVocabulary(effective, catalog) {
  const wake = effective.wake;
  if (wake.engine === 'sherpa') {
    return wake.phrases.map((phrase) => ({
      phrase, names: phrase === 'hey jarvis' ? BUILTIN_WAKE_HEADS[0].names : [],
    }));
  }
  if (wake.engine === 'openwakeword') {
    // The EFFECTIVE config always carries words; reading a missing map as "no
    // words" would refuse nothing and let every self-waking line through.
    if (!wake.words || typeof wake.words !== 'object' || Array.isArray(wake.words)) {
      throw new Error('wake.words must be the effective words map under the openwakeword engine');
    }
    return loadedWakeHeads(wake.words, catalog || impliedCatalog(wake.words));
  }
  throw new Error(`unknown wake engine "${wake.engine}"`);
}

/**
 * The phrases the self-wake check and the cue lint REFUSE: what the armed engine
 * would fire on. Default config, either engine: ['hey jarvis', 'jarvis'] --
 * exactly the list that was hard-coded before wake words became configurable.
 *
 * @param {{wake: {engine: string, phrases: string[], words: object}}} effective
 *   the EFFECTIVE voice config (defaults filled, as readVoiceConfig returns it)
 * @param {ReadonlyArray<{id: string, phrase: string, names: readonly string[]}>} [catalog]
 * @returns {string[]}
 */
export function wakePhrasesOf(effective, catalog) {
  const out = [];
  for (const { phrase, names } of wakeVocabulary(effective, catalog)) {
    for (const p of [phrase, ...names]) if (!out.includes(p)) out.push(p);
  }
  return out;
}

/**
 * The wake-word tokens the head-phrase lead-in may absorb: the pre-roll hands the
 * ASR the TAIL of whichever word fired ("Phoenix, agent church ..."). Distinctive
 * tokens only; the greetings stay in voice-routing.js's HEAD_LEAD_IN_WORDS with
 * the ASR particles. Default config, either engine: ['jarvis'].
 *
 * @param {object} effective - see wakePhrasesOf
 * @param {ReadonlyArray<{id: string, phrase: string}>} [catalog]
 * @returns {string[]}
 */
export function leadInWordsOf(effective, catalog) {
  const out = [];
  for (const { phrase } of wakeVocabulary(effective, catalog)) {
    for (const t of distinctiveTokens(phrase)) if (!out.includes(t)) out.push(t);
  }
  return out;
}
