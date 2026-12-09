// Synthetic MEMORY folder generator (instrument only). Never point at a live root.
import fs from 'node:fs';
import path from 'node:path';

const FIRST = ['Alice','Bob','Carol','David','Erin','Frank','Grace','Henry','Irene','Jack','Karen','Leo','Maria','Nathan','Olivia','Peter','Quinn','Rachel','Samuel','Tina','Victor','Wendy','Xavier','Yolanda','Zach'];
const LAST = ['Johnson','Smith','Garcia','Miller','Davis','Lopez','Wilson','Moore','Taylor','Anderson','Thomas','Jackson','White','Harris','Martin','Thompson','Robinson','Clark','Lewis','Walker','Hall','Allen','Young','King','Wright'];
const ORG = ['Acme Corporation','Globex Industries','Initech Systems','Umbrella Holdings','Hooli Networks','Stark Dynamics','Wayne Enterprises','Cyberdyne Labs','Soylent Foods','Vandelay Imports'];
const CITY = ['Boston','Denver','Austin','Seattle','Chicago','Phoenix','Atlanta','Portland','Nashville','Miami'];

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

// sparse mode: big name vocabulary, 2 people per short paragraph => entity count grows with
// file count and relationship count stays roughly linear (dense mode saturates and is O(pairs)).
export function seedSparse(dir, nFiles, { seed = 7, paragraphs = 3 } = {}) {
  const r = rng(seed);
  const SYL = ['ka','lo','mi','ra','ten','vo','shu','bel','dor','nym','ex','far','gan','hul','jib'];
  const word = () => { let w = ''; const n = 2 + Math.floor(r() * 2); for (let i = 0; i < n; i++) w += SYL[Math.floor(r() * SYL.length)]; return w[0].toUpperCase() + w.slice(1); };
  const person = () => `${word()} ${word()}`;
  fs.mkdirSync(path.join(dir, 'notes'), { recursive: true });
  for (let i = 0; i < nFiles; i++) {
    const lines = [`# Note ${i}`, ''];
    for (let p = 0; p < paragraphs; p++) lines.push(`${person()} met ${person()} in ${CITY[Math.floor(r() * CITY.length)]} about token t${i}x${p}x${Math.floor(r() * 1e6)}.`, '');
    fs.writeFileSync(path.join(dir, 'notes', `note-${String(i).padStart(5, '0')}.md`), lines.join('\n'));
  }
}

export function seedMemory(dir, nFiles, { seed = 1, paragraphs = 6 } = {}) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const person = () => `${pick(FIRST)} ${pick(LAST)}`;
  fs.mkdirSync(path.join(dir, 'notes'), { recursive: true });
  for (let i = 0; i < nFiles; i++) {
    const lines = [`# Meeting notes ${i}`, ''];
    for (let p = 0; p < paragraphs; p++) {
      lines.push(`${person()} met ${person()} from ${pick(ORG)} in ${pick(CITY)} to discuss project ${pick(LAST)}-${Math.floor(r() * 5000)}. `
        + `${person()} reported to ${person()} about the ${pick(ORG)} contract and the ${pick(CITY)} office move. `
        + `Unique token t${i}x${p}x${Math.floor(r() * 1e6)} recorded for the ${pick(CITY)} review.`, '');
    }
    fs.writeFileSync(path.join(dir, 'notes', `note-${String(i).padStart(5, '0')}.md`), lines.join('\n'));
  }
}
