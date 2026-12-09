/**
 * The client half of the server's authored-file path rule
 * (`scripts/dashboard/server/lib/automation-files.js`: `segmentsOf` and
 * `authoredProblem`). It exists so a bad name is refused BEFORE the request, with
 * the reason; the server re-checks everything and stays the authority. If the
 * server's rule changes, `automation-file-name.test.ts` is where the case that
 * moved gets written first.
 */

/** Extensions an authored file may have -- the server's `TEXT_EXTENSIONS`. */
const TEXT_EXTENSIONS = ['.md', '.txt', '.csv', '.tsv', '.json', '.yaml', '.yml', '.html', '.htm', '.css', '.xml'];
/** The wiring, never an authored file -- the server's `PROTECTED_BASENAMES`. */
const PROTECTED_BASENAMES = ['graph.json', 'layout.json'];
const MAX_PATH_CHARS = 300;
const DEVICE_NAME = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

/** The folder-relative path a "New file" in `dir` would create. */
export const newFilePath = (dir: string, name: string): string => `${dir}/${name.trim()}`;

/**
 * Why `name` (typed into a "New file" box for the folder `dir`) would be
 * refused, or null. The path is judged whole -- folder included -- because the
 * server's length limit is on the whole.
 */
export function newFileProblem(name: string, dir = 'rules'): string | null {
  const trimmed = name.trim();
  if (trimmed === '') return 'Name the file.';
  const rel = newFilePath(dir, trimmed);
  if (rel.length > MAX_PATH_CHARS) return `The path may be at most ${MAX_PATH_CHARS} characters.`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return 'The name may not hold control characters.';
  if (trimmed.includes('\\')) return 'The name may not hold a backslash (use "/" for a subfolder).';
  if (trimmed.startsWith('/') || /^[A-Za-z]:/.test(trimmed)) return 'The name is relative to the folder; it cannot be absolute.';
  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') return 'The name has an empty, "." or ".." segment.';
    if (seg.startsWith('.')) return 'Names starting with "." are never served.';
    if (seg.includes(':') || seg.includes('~') || /[. ]$/.test(seg) || DEVICE_NAME.test(seg)) {
      return `"${seg}" is not a portable file name (no ":", "~", trailing "." or space, or device names).`;
    }
  }
  const base = (segments[segments.length - 1] as string).toLowerCase();
  if (PROTECTED_BASENAMES.includes(base)) return `"${base}" is the automation's wiring, saved from the canvas, not here.`;
  if (base.endsWith('.ts')) return 'Code (.ts) is edited from the Code tab, not here.';
  if (!TEXT_EXTENSIONS.some((ext) => base.endsWith(ext) && base.length > ext.length)) {
    return `Only text files can be made here (${TEXT_EXTENSIONS.join(' ')}).`;
  }
  return null;
}
