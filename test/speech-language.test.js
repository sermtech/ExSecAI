// Which language a reply is voiced in under voice.json language 'auto'
// (core/speech-language.js): a clear reply is named, anything unclear is null so
// the engine keeps the voice it already had.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectSpeechLanguage } from '../scripts/core/speech-language.js';

test('a reply in each Pocket language is named', () => {
  const replies = {
    en: 'Sure, here are three tips for learning a language: listen every day and speak with people.',
    pt: 'Claro! Aqui estão três dicas para aprender português: ouça podcasts todos os dias.',
    es: '¡Claro! Aquí tienes tres consejos para aprender español: escucha música y habla cada día.',
    fr: 'Bien sûr ! Voici trois conseils pour apprendre le français : écoutez la radio et parlez chaque jour.',
    de: 'Guten Morgen! Hier sind drei Tipps zum Deutschlernen: Hör jeden Tag zu und sprich mit dir selbst.',
    it: "Certo! Ecco tre consigli per imparare l'italiano: ascolta la radio e parla ogni giorno.",
    nl: 'Natuurlijk! Hier zijn drie tips om Nederlands te leren: luister elke dag naar de radio.',
  };
  for (const [lang, text] of Object.entries(replies)) assert.equal(detectSpeechLanguage(text), lang, text);
});

test('short or shared-word English never flips the voice (the reviewer\'s cases)', () => {
  for (const text of ['Ok.', 'Switched.', 'Use the os module as a fallback.', 'No, um, as I said.', 'Die Hard is a film.']) {
    assert.notEqual(detectSpeechLanguage(text) ?? 'en', 'pt', text);
    assert.ok([null, 'en'].includes(detectSpeechLanguage(text)), `${text} -> ${detectSpeechLanguage(text)}`);
  }
});
