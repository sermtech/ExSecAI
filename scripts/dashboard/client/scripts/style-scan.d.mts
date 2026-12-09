// Types for style-scan.mjs, so src/lib/style-ratchet.test.ts typechecks.
// The scanner stays plain .mjs because it must run under `node` with no loader.
export type Category = 'var-color' | 'text-px' | 'z-raw' | 'hex' | 'palette';
export type Counts = Partial<Record<Category, number>>;
export const CLIENT_ROOT: string;
export const BASELINE_PATH: string;
export const CATEGORIES: Category[];
export function loadVocabulary(cssText?: string): { aliases: Map<string, string>; textSteps: string[]; layers: string[] };
export function extractStrings(src: string): { text: string; before: string }[];
export function countStyle(src: string, opts: { tsx: boolean; aliases: Map<string, string> }): Record<Category, number>;
export function scanStyle(clientRoot?: string): Record<string, Counts>;
export function totals(scan: Record<string, Counts>): Record<Category, number>;
export function serializeBaseline(scan: Record<string, Counts>): string;
