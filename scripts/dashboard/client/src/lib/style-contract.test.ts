import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { extractStrings } from '../../scripts/style-scan.mjs';

/**
 * Drift guards for two style rules that were each broken in hundreds of places
 * and that nothing in the type system or the linter can catch.
 *
 * Both were fixed in one pass. Both are the kind of thing that comes back the
 * next time somebody writes a button, because the broken form is the one that
 * looks obviously correct. So the rules are asserted here rather than written
 * down in a document nobody re-reads.
 */

const SRC = join(__dirname, '..');

function tsxFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) tsxFiles(p, out);
    else if (name.endsWith('.tsx') && !name.includes('.test.')) out.push(p);
  }
  return out;
}

const FILES = tsxFiles(SRC);
const rel = (p: string) => relative(SRC, p).split(sep).join('/');

describe('theme-fragile fills', () => {
  /*
   * A `white/N` alpha is invisible over the four LIGHT themes (paper #f8f8f8,
   * frost #eceff4, dawn #fdf6ee, sky #f4f8fc). 537 of them across 98 files meant
   * panel headers with no panel and row-hovers with no hover.
   *
   * The exceptions below are the ONLY legitimate ones: each sits on a surface
   * that is dark in every theme, so white there is a deliberate choice rather
   * than an accident of having developed against the dark default. Adding to
   * this list is allowed -- but it should be a decision, which is what having
   * to edit this list makes it.
   */
  const ALLOWED_WHITE = new Set([
    // Presenter toolbar: a bg-black/70 pill inside fullscreen present mode.
    'components/workspace/draw/PresenterOverlay.tsx',
    // Checkbox and play affordances sitting on the video thumbnail image.
    'components/youtube/VideoCard.tsx',
  ]);

  it('uses tokens, not white alphas, outside the permanently-dark surfaces', () => {
    const offenders: string[] = [];
    for (const f of FILES) {
      if (ALLOWED_WHITE.has(rel(f))) continue;
      const src = readFileSync(f, 'utf8');
      // Tailwind alpha utilities only: bg-white/5, hover:bg-white/[0.04], etc.
      const hits = src.match(/(?:^|[\s"'`:])(?:group-)?(?:hover:|focus:|active:)?(?:bg|border|divide|text|ring)-white\/[[\]0-9.]+/g);
      if (hits) offenders.push(`${rel(f)}: ${hits.length} (${hits[0].trim()})`);
    }
    expect(offenders).toEqual([]);
  });
});

describe('transition-property collisions', () => {
  /*
   * `transition-colors` and `transition-transform` both compile to the SAME
   * declaration, `transition-property`. The generated stylesheet emits them in
   * the order .transition-all, .transition-colors, .transition-opacity,
   * .transition-transform, so an element carrying two of them silently keeps
   * only the last -- which is how adding a press animation quietly deletes a
   * hover fade. 203 class strings had landed in that state.
   *
   * `.transition-press` (index.css) declares one explicit property list
   * covering colour, opacity, shadow and transform, and is the fix.
   */
  const CONFLICTING = ['transition-colors', 'transition-opacity', 'transition-all'];

  /*
   * The quote scan below pairs quote characters blindly, so ONE apostrophe in a
   * comment ("the owner's number") flips the pairing for the rest of the file and
   * glues the class strings of neighbouring elements into one fake offender
   * (SettingsPage.tsx, 2026-10). Comments are blanked first, keeping newlines so
   * reported line numbers stay true. `//` only counts at line start or after
   * whitespace, so `https://` inside a string is left alone.
   */
  const blankComments = (src: string) =>
    src
      .replace(/\/\*[\s\S]*?\*\//g, c => c.replace(/[^\r\n]/g, ' '))
      .replace(/(^|[ \t])\/\/[^\r\n]*/gm, (_c, pre: string) => pre + ' ');

  it('never puts transition-transform beside another transition-* utility', () => {
    const offenders: string[] = [];
    for (const f of FILES) {
      const src = blankComments(readFileSync(f, 'utf8'));
      // Every quoted or backticked string, newlines allowed (template literals
      // holding conditional class expressions span lines constantly here).
      for (const m of src.matchAll(/`[^`]*`|"[^"]*"|'[^']*'/gs)) {
        const s = m[0];
        if (!s.includes('transition-transform')) continue;
        if (!CONFLICTING.some(c => s.includes(c))) continue;
        const line = src.slice(0, m.index).split('\n').length;
        offenders.push(`${rel(f)}:${line}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('ink on a solid fill (accent, error)', () => {
  /*
   * White on the default accent (#22c55e) is about 2.2:1, well under the 4.5:1
   * floor, and the codebase had 29 buttons doing it against 65 doing the right
   * thing. --on-accent is the single answer; nothing should pair a literal
   * black or white with the accent fill again.
   */
  /*
   * Scoped to the SEGMENT that follows the fill, not to the whole class
   * string. A ternary routinely holds two branches in one template literal --
   * `danger ? 'bg-err text-on-err' : 'bg-accent text-on-accent'` -- and a
   * string-wide search reads one branch's ink as the other branch's violation.
   * The segment ends at the next background utility of a different family,
   * which is where the other branch begins; a tint of the same fill
   * (`hover:bg-accent/90`) does not end it.
   */
  function fillSegments(classString: string, fill: RegExp, sameFamily: string): string[] {
    const segs: string[] = [];
    const re = new RegExp(fill.source, 'g');
    const next = new RegExp(String.raw`(?<![\w-])bg-(?!${sameFamily})`);
    const prev = new RegExp(next.source, 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(classString)) !== null) {
      const rest = classString.slice(m.index + m[0].length);
      const nextFill = rest.search(next);
      segs.push(nextFill === -1 ? rest : rest.slice(0, nextFill));
      // The ink is as often written BEFORE the fill (`text-white bg-err`), so
      // the segment also runs back to the string's opening quote or the
      // previous fill of another family, whichever is nearer.
      const before = classString.slice(0, m.index);
      const lastOther = [...before.matchAll(prev)].pop();
      const start = Math.max(before.lastIndexOf("'"), before.lastIndexOf('"'), before.lastIndexOf('`'),
        lastOther ? lastOther.index + lastOther[0].length : -1);
      segs.push(before.slice(start + 1));
    }
    return segs;
  }

  // A literal black/white, or a hardcoded near-black hex -- the second
  // spelling of --on-accent that existed in a dozen places (#04140a,
  // #052e14) and drifts from the token the moment an accent changes.
  const LITERAL_INK = /\btext-(?:white|black)\b|text-\[#[0-9a-fA-F]{6}\]/;

  function offendersFor(fill: RegExp, sameFamily: string): string[] {
    const offenders: string[] = [];
    for (const f of FILES) {
      // One entry per quoted string or template chunk (style-scan.mjs): a
      // regex over the raw source pairs quotes across an apostrophe in a
      // comment and silently skipped NavMenus' `text-white bg-err`.
      for (const { text } of extractStrings(readFileSync(f, 'utf8'))) {
        if (fillSegments(text, fill, sameFamily).some((seg) => LITERAL_INK.test(seg))) {
          offenders.push(`${rel(f)}: ${text.trim().slice(0, 80)}`);
        }
      }
    }
    return offenders;
  }

  it('pairs the accent fill with --on-accent, never a literal', () => {
    // Both spellings of the solid fill: the P1 utility and the old bracket. A
    // tint (`bg-accent/15`) is not a fill and keeps its own ink.
    const ACCENT_FILL = /bg-\[var\(--accent-primary(?:-hover)?\)\]|(?<![\w-])bg-accent(?![\w/-])/;
    expect(offendersFor(ACCENT_FILL, String.raw`accent|\[var\(--accent-primary`)).toEqual([]);
  });

  it('pairs the error fill with --on-err, never a literal', () => {
    /*
     * White on --status-error is under 4.5:1 in 27 of 32 themes and near-black
     * fails on four, so `text-on-err` (index.css; live-contrast.test.ts holds it
     * in every theme) is the only ink that reads everywhere. The files below
     * still pair the fill with `text-white`; they belonged to other areas on
     * 2026-10-20. Migrate one and delete it from this list -- the list may only
     * shrink.
     */
    const NOT_YET_MIGRATED = new Set([
      'contexts/ConfirmContext.tsx',
    ]);
    const ERR_FILL = /bg-\[var\(--status-error\)\]|bg-\[--status-error\]|(?<![\w-])bg-err(?![\w/-])/;
    const all = offendersFor(ERR_FILL, String.raw`err|\[var\(--status-error|\[--status-error`);
    expect(all.filter((o) => !NOT_YET_MIGRATED.has(o.split(':')[0]))).toEqual([]);
    for (const f of NOT_YET_MIGRATED) {
      expect(all.some((o) => o.startsWith(`${f}:`)),
        `${f} no longer pairs the error fill with a literal ink: remove it from NOT_YET_MIGRATED`).toBe(true);
    }
  });
});

describe('dialog backdrops', () => {
  /*
   * A backdrop dims the page so the dialog separates from it, and how much
   * dimming that takes depends on the theme: a dark page needs a darker, more
   * opaque scrim than a light one. `bg-scrim` (--scrim, index.css) is that one
   * value per theme mode; a literal `bg-black/N` is one value for every theme,
   * and the backdrops used five of them, 30 to 70 (Rule T4). 47 backdrops in
   * 45 files moved to the token on 2026-10-20.
   *
   * A backdrop is recognised as a class string holding `inset-0` and a
   * `bg-black` token. The exceptions below cover the page without being a
   * dialog backdrop; adding to the list should be a decision.
   */
  const NOT_A_BACKDROP = new Set([
    // Layout-computing tint over the graph canvas: pointer-events-none, no dialog.
    'components/graph/GraphCanvas.tsx',
    // Hover tint over a video thumbnail image.
    'components/youtube/VideoCard.tsx',
  ]);

  it('use bg-scrim, never a bg-black/N literal', () => {
    const offenders: string[] = [];
    for (const f of FILES) {
      if (NOT_A_BACKDROP.has(rel(f))) continue;
      for (const { text } of extractStrings(readFileSync(f, 'utf8'))) {
        if (/(?<![\w-])inset-0(?![\w-])/.test(text) && /(?<![\w-])bg-black(?:\/[\w.[\]]+)?(?![\w-])/.test(text)) {
          offenders.push(`${rel(f)}: ${text.trim().slice(0, 80)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('design tokens exist', () => {
  /*
   * The audit's largest single finding: 206 references to 14 custom properties
   * that were declared in no stylesheet at all. An undefined var() is not inert
   * -- border-color falls back to currentColor (a bright line) and
   * background-color to transparent (an invisible control). Nothing in tsc or
   * eslint sees it, so it is checked here.
   */
  it('has a declaration for every --token referenced from TS/TSX', () => {
    const cssSources = [
      'index.css',
      'components/ide/ide-theme.css',
      'components/schedule/fullcalendar-theme.css',
      'components/workspace/lesson/lessonview.css',
    ].map(p => readFileSync(join(SRC, p), 'utf8')).join('\n');

    const declared = new Set(
      [...cssSources.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gm)].map(m => m[1]),
    );

    const referenced = new Map<string, string>();
    for (const f of FILES) {
      const src = readFileSync(f, 'utf8');
      // `var(--x)` with NO fallback. A fallback is a deliberate default, so
      // those are out of scope -- it is the bare reference that renders wrong.
      for (const m of src.matchAll(/var\((--[a-z0-9-]+)\)/g)) {
        if (!referenced.has(m[1])) referenced.set(m[1], rel(f));
      }
    }

    const missing = [...referenced.entries()]
      .filter(([token]) => !declared.has(token))
      // Tailwind declares its own theme vars (--text-body and friends) via
      // @theme, which this naive parser does see, so nothing else is exempt.
      .map(([token, file]) => `${token} (first seen in ${file})`);

    expect(missing).toEqual([]);
    // It reads every .tsx under src/ synchronously: ~0.1s alone, 1.2s measured
    // in a full parallel run, and it crossed vitest's 5s default once under
    // heavier disk load (2026-10-15). The limit was never the contract.
  }, 20000);
});
