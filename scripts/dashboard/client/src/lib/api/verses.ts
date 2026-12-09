import { fetchJSON, BASE } from './base';

/** One verse for a new chat (GET /api/verses/random). `translation` is the short name, e.g. "BSB". */
export interface Verse {
  text: string;
  reference: string;
  translation: string;
}

/** The books, translations and presets Settings offers -- the server's one definition. */
export interface VerseCatalog {
  books: { code: string; name: string }[];
  translations: { id: string; short: string; label: string }[];
  presets: { id: string; label: string; books: string[] }[];
}

export const fetchRandomVerse = ({ books, translation }: { books: string[]; translation: string }) =>
  fetchJSON<Verse>(`${BASE}/verses/random?${new URLSearchParams({ books: books.join(','), translation })}`);

export const fetchVerseCatalog = () => fetchJSON<VerseCatalog>(`${BASE}/verses/catalog`);
