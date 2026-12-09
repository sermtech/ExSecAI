/**
 * Which language a piece of reply text is written in, among the languages Pocket
 * TTS speaks -- for voice.json `language: 'auto'`, where the reply is voiced in
 * the language it was written in.
 *
 * A function-word count, not a model: the seven languages share an alphabet but
 * barely share their commonest short words, and a reply sentence carries several
 * of them. It answers null when the text is too short or too close to call, and
 * the caller keeps the language it was already speaking -- so one German word in
 * an English sentence never flips the voice, and neither does a lone "ok".
 */

const WORDS = {
  en: 'the and is are you to of in that it for with this be on not have what your can will do was',
  pt: 'o os as um uma de do da dos das que e em para com não é você eu mais por como mas se isso está são pode tem muito também',
  es: 'el los las un una de del que y en para con no es tú yo más por como pero si esto está son muy',
  fr: 'le la les un une des du de que et en pour avec ne pas est tu je vous il elle ce cette sont mais',
  de: 'der die das ein eine und ist nicht ich du sie wir mit für auf zu den dem des sich auch es sind',
  it: 'il lo la gli le un una di del della che e è per con non io tu sono ma come più questo anche',
  nl: 'de het een en is niet ik je jij we met voor op te van dat die zijn ook maar er om naar wat',
};

const LEXICON = Object.fromEntries(Object.entries(WORDS).map(([lang, list]) => [lang, new Set(list.split(' '))]));

/** Letters that occur in one candidate language and not the others (ê and ç are Portuguese AND French, so neither). */
const MARKS = { pt: /[ãõ]/u, es: /[ñ¿¡]/u, de: /[äöüß]/u, fr: /[œèëû]/u, it: /[ò]/u };

/**
 * Fewer points than this and the text says nothing reliable. Three, because two
 * short words collide across languages in plain English ("the os module as a
 * fallback" has Portuguese "os" and "as"); a mark letter scores two on its own.
 */
const MIN_HITS = 3;

/**
 * @param {string} text
 * @returns {'en'|'pt'|'es'|'fr'|'de'|'it'|'nl'|null}
 */
export function detectSpeechLanguage(text) {
  const lower = String(text || '').toLowerCase();
  const tokens = lower.match(/\p{L}+/gu) || [];
  /** @type {Record<string, number>} */
  const score = {};
  for (const lang of Object.keys(LEXICON)) {
    let hits = 0;
    for (const t of tokens) if (LEXICON[lang].has(t)) hits += 1;
    if (MARKS[lang]?.test(lower)) hits += 2;
    score[lang] = hits;
  }
  const ranked = Object.entries(score).sort((a, b) => b[1] - a[1]);
  const [[best, top], [, second]] = ranked;
  if (top < MIN_HITS) return null;
  // A clear lead, not a tie: Spanish, Portuguese and Italian share "de", "que",
  // "con", so a sentence of only shared words stays with the current voice.
  if (top - second < 2 && top < second * 1.5) return null;
  return /** @type {any} */ (best);
}
