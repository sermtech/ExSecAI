// Synthetic MEMORY folder generator for the memory host tests and probe. Entity count
// grows with file count (two invented names per paragraph), so a few hundred files make
// a graph rebuild that takes long enough to matter. Never point it at a live root.
import fs from 'node:fs';
import path from 'node:path';

const SYLLABLES = ['ka', 'lo', 'mi', 'ra', 'ten', 'vo', 'shu', 'bel', 'dor', 'nym', 'ex', 'far', 'gan', 'hul', 'jib'];
const CITIES = ['Boston', 'Denver', 'Austin', 'Seattle', 'Chicago', 'Phoenix', 'Atlanta', 'Portland', 'Nashville', 'Miami'];

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/** Write `nFiles` markdown notes under `<dir>/notes`. Deterministic for a given seed. */
export function seedMemory(dir, nFiles, { seed = 7, paragraphs = 3 } = {}) {
  const r = rng(seed);
  const word = () => {
    let w = '';
    const n = 2 + Math.floor(r() * 2);
    for (let i = 0; i < n; i++) w += SYLLABLES[Math.floor(r() * SYLLABLES.length)];
    return w[0].toUpperCase() + w.slice(1);
  };
  const person = () => `${word()} ${word()}`;
  fs.mkdirSync(path.join(dir, 'notes'), { recursive: true });
  for (let i = 0; i < nFiles; i++) {
    const lines = [`# Note ${i}`, ''];
    for (let p = 0; p < paragraphs; p++) {
      lines.push(`${person()} met ${person()} in ${CITIES[Math.floor(r() * CITIES.length)]} about token t${i}x${p}x${Math.floor(r() * 1e6)}.`, '');
    }
    fs.writeFileSync(path.join(dir, 'notes', `note-${String(i).padStart(5, '0')}.md`), lines.join('\n'));
  }
}
