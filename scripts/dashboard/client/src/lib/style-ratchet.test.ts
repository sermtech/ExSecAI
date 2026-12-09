/**
 * STYLE RATCHET (docs/design/DESIGN-SYSTEM.md section 14, items 1-2): no file
 * gains a legacy style pattern the design system replaces, and none loses one
 * without the baseline being lowered -- so a migration sticks. The client-side
 * twin of the server's sync-IO ratchet (repo test/no-new-sync-io.test.js).
 *
 * Counting rules live in scripts/style-scan.mjs, the ONE definition shared with
 * the baseline writer. style-contract.test.ts holds the rules that are already
 * at zero and are banned outright; this file holds the ones still being paid
 * down. When a category reaches zero everywhere, move it there as a ban.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  scanStyle, countStyle, extractStrings, loadVocabulary, BASELINE_PATH, CATEGORIES,
  type Category, type Counts,
} from '../../scripts/style-scan.mjs';

const VOCAB = loadVocabulary();
const aliasList = [...VOCAB.aliases].map(([v, u]) => `[var(${v})] -> ${u}`).join(', ');

const REPLACEMENT: Record<Category, string> = {
  'var-color': `use the semantic utility, e.g. text-[var(--text-secondary)] -> text-fg-2 (${aliasList})`,
  'text-px': `use a type step: ${VOCAB.textSteps.join(', ')}`,
  'z-raw': `use a named layer: ${VOCAB.layers.join(', ')}`,
  hex: 'use a theme variable through a semantic utility (text-fg, bg-surface, text-err ...), never a literal colour',
  palette: 'use a semantic colour (text-ok, text-warn, text-err, text-info, text-fg, bg-surface, text-on-accent ...); palette colours ignore the theme',
};

const UPDATER = 'node scripts/dashboard/client/scripts/update-style-baseline.mjs';

describe('style ratchet', () => {
  it('no file gains a legacy style pattern, and none loses one without lowering the baseline', () => {
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as Record<string, Counts>;
    const current = scanStyle();
    const rose: string[] = [];
    const fell: string[] = [];
    // Pre-commit scope (githooks/pre-commit gate 3): judge only the files being
    // committed, so another change's not-yet-recorded improvement elsewhere in
    // the tree cannot block this one. Unset = the whole tree, which is what the
    // full suite checks.
    const only = process.env.STYLE_RATCHET_FILES?.split(/\s+/).filter(Boolean);
    for (const file of new Set([...Object.keys(baseline), ...Object.keys(current)])) {
      if (only && !only.includes(file)) continue;
      for (const c of CATEGORIES) {
        const was = baseline[file]?.[c] ?? 0;
        const now = current[file]?.[c] ?? 0;
        if (now > was) rose.push(`  ${file} [${c}]: baseline ${was}, now ${now} -- ${REPLACEMENT[c]}`);
        else if (now < was) fell.push(`  ${file} [${c}]: baseline ${was}, now ${now}`);
      }
    }
    expect(rose, `Legacy style patterns rose:\n${rose.join('\n')}\nFor a deliberate increase run \`${UPDATER}\` and justify it in the commit message.`).toEqual([]);
    expect(fell, `Legacy style patterns fell below the baseline (good). Lower the baseline so they cannot silently return:\n${fell.join('\n')}\nRun: ${UPDATER}`).toEqual([]);
  }, 20000);
});

describe('style counter', () => {
  const count = (src: string, tsx = true) => countStyle(src, { tsx, aliases: VOCAB.aliases });

  it('reads the alias map from index.css', () => {
    expect(VOCAB.aliases.get('--text-secondary')).toBe('fg-2');
    expect(VOCAB.aliases.get('--bg-primary')).toBe('bg');
    expect(VOCAB.aliases.has('--nav-hover-bg')).toBe(false);
  });

  it('var-color: aliased variables count in every bracket form, unaliased ones do not', () => {
    expect(count(`<div className="text-[var(--text-secondary)] hover:bg-[var(--bg-primary)] border-t-[var(--border-default)]" />`)['var-color']).toBe(3);
    expect(count(`const a = 'bg-[--status-error] text-(--text-muted) bg-[var(--accent-primary)]/10';`)['var-color']).toBe(3);
    expect(count(`const a = 'bg-[var(--nav-hover-bg)] text-[var(--text-tertiary)]';`)['var-color']).toBe(0);
    // Only colour utilities count: context-* is not one.
    expect(count(`const a = 'text-[var(--text-secondary)] context-[var(--text-secondary)]';`)['var-color']).toBe(1);
  });

  it('text-px: arbitrary pixel font sizes', () => {
    expect(count(`const a = 'text-[13px] md:text-[10.5px] text-cap w-[13px]';`)['text-px']).toBe(2);
  });

  it('z-raw: bracketed and numeric z-index, not the named layers', () => {
    expect(count(`const a = 'z-[9999] -z-[1] z-10 hover:z-50 z-sticky z-max z-0 z-60';`)['z-raw']).toBe(4);
  });

  it('palette: Tailwind palette, white and black, with alphas', () => {
    expect(count(`const a = 'text-red-400 bg-green-500/10 text-white bg-black/50 from-sky-500 hover:border-white/[0.04]';`).palette).toBe(6);
    expect(count(`const a = 'text-fg-2 bg-surface text-err text-whitesmoke bg-red-450 text-transparent';`).palette).toBe(0);
  });

  it('hex: colours in class brackets and style values; not ids, anchors, url() refs or entities', () => {
    expect(count(`<div className="bg-[#1a1a1a] shadow-[0_0_4px_#fff]" style={{ color: '#22c55e', border: '1px solid #333' }} />`).hex).toBe(4);
    expect(count(`<a href="#add" /><div id="#fed" /><Link to={'#bad'} /><path fill="url(#abc)" />`).hex).toBe(0);
    expect(count(`const a = '#section'; const b = 'issue #12 #fffff'; const e = '&#123;';`).hex).toBe(0);
    // In a .ts file only the class-bracket form counts (a .ts colour table is
    // not a component style).
    expect(count(`const a = '#22c55e'; const b = 'bg-[#22c55e]';`, false).hex).toBe(1);
  });

  it('ignores comments, identifiers and prose; reads template text and ${} strings', () => {
    const src = [
      '// text-[var(--text-secondary)] text-white z-10 in a line comment',
      '/* bg-[#111] text-[12px]',
      '   z-[50] block comment */',
      '{/* text-red-400 in a JSX comment */}',
      'const z = q-10; const tz = z-10;',
      "const prose = 'use text-white. Not text-red-400, ever';",
      'const t = `px-2 text-[11px] ${on ? \'text-white\' : \'text-fg-2\'} z-[5]`;',
    ].join('\n');
    const c = count(src);
    expect(c).toEqual({ 'var-color': 0, 'text-px': 1, 'z-raw': 1, hex: 0, palette: 1 });
  });

  it('treats a comment opener glued to a word as JSX text, so it cannot swallow the file', () => {
    const src = '<p>see MEMORY/*.md and https://x.io</p>\n<div className="text-white" />';
    expect(count(src).palette).toBe(1);
    expect(extractStrings(src).map(s => s.text)).toContain('text-white');
  });
});
