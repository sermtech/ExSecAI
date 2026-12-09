import { describe, it, expect } from 'vitest';
import { applyPersona, parsePersona, PERSONA_SECTIONS, type PersonaEdit, type SectionValue } from './agent-persona';

const FRONT = [
  '---',
  'description: Owns my studies.',
  'kind: owner',
  'private: false',
  'budget_runs_per_week: 10',
  'wake_schedule: daily 07:00; weekly sunday 18:00',
  'wake_email: from:(examplecollege.edu)',
  'wake_email_account: me@example.com',
  'wake_deadline_within: 3d',
  'skills: google-all, course-reader',
  'color: #22c55e',
  '---',
];
const BODY = [
  '# Agent: Studies & Career',
  '',
  '## Persona',
  'Calm, practical study coach.',
  'Short messages.',
  '',
  '## Rules',
  '- Never schedule study over Weekend.',
  '- Write project facts into the class folder.',
  '',
  '## Goals',
  '- CRS201: finish with an A by 2026-12-15.',
  '- CRS202: no late assignment.',
  '',
  '## Do without asking',
  'Read, draft study plans and emails.',
  '',
  '## Ask me first',
  '- Send anything to a person.',
  '- Pay.',
];

const make = (eol: string, opts: { bom?: boolean; trailing?: boolean; extra?: string[] } = {}) => {
  const body = opts.extra ? [...BODY, '', ...opts.extra] : BODY;
  return `${opts.bom ? '﻿' : ''}${[...FRONT, ...body].join(eol)}${opts.trailing === false ? '' : eol}`;
};

const list = (...items: string[]): SectionValue => ({ kind: 'list', items });
const prose = (text: string): SectionValue => ({ kind: 'text', text });

/** Parse then apply every section and setting exactly as read: must change nothing. */
function reapply(text: string): string {
  const doc = parsePersona(text);
  const sections: PersonaEdit['sections'] = {};
  for (const name of PERSONA_SECTIONS) {
    const v = doc.sections[name];
    if (v) sections[name] = v;
  }
  return applyPersona(text, { sections, settings: doc.settings });
}

describe('parsePersona', () => {
  it('reads the persona as text, the bullet sections as lists and a prose list section as text', () => {
    const doc = parsePersona(make('\n'));
    expect(doc.sections.Persona).toEqual(prose('Calm, practical study coach.\nShort messages.'));
    expect(doc.sections.Goals).toEqual(list('CRS201: finish with an A by 2026-12-15.', 'CRS202: no late assignment.'));
    expect(doc.sections.Rules).toEqual(list('Never schedule study over Weekend.', 'Write project facts into the class folder.'));
    expect(doc.sections['Do without asking']).toEqual(prose('Read, draft study plans and emails.'));
    expect(doc.sections['Ask me first']).toEqual(list('Send anything to a person.', 'Pay.'));
    expect(doc.settings.wake_schedule).toBe('daily 07:00; weekly sunday 18:00');
  });

  it('reads a missing section as null and an empty one as an empty list', () => {
    const doc = parsePersona('---\nkind: owner\n---\n# Agent: X\n\n## Persona\nHi\n\n## Rules\n\n## Goals\n- a\n');
    expect(doc.sections['Ask me first']).toBeNull();
    expect(doc.sections.Rules).toEqual(list());
  });

  it('does not take a ## line inside a code fence, or a ### subsection, for a section boundary', () => {
    const text = '---\nkind: owner\n---\n## Persona\nHi\n```\n## Rules\n```\n### Notes\nmore\n\n## Rules\n- one\n';
    const doc = parsePersona(text);
    expect(doc.sections.Persona).toEqual(prose('Hi\n```\n## Rules\n```\n### Notes\nmore'));
    expect(doc.sections.Rules).toEqual(list('one'));
  });
});

describe('round trip: parse then apply with no edit returns the identical text', () => {
  const cases: [string, string][] = [
    ['LF', make('\n')],
    ['CRLF', make('\r\n')],
    ['a BOM before the frontmatter', make('\n', { bom: true })],
    ['CRLF and a BOM', make('\r\n', { bom: true })],
    ['no final newline', make('\n', { trailing: false })],
    ['an unknown section', make('\n', { extra: ['## Notes for me', 'Keep this exactly.', '- odd   spacing'] })],
    ['an unknown section in the middle', make('\n').replace('## Goals', '## Scratch\nkeep\n\n## Goals')],
    ['odd bullets and blank lines between them', make('\n').replace('- Pay.', '*   Pay.\n\n+ Delete.')],
  ];
  it.each(cases)('%s', (_name, text) => {
    expect(reapply(text)).toBe(text);
    expect(applyPersona(text, {})).toBe(text);
  });
});

describe('applyPersona: edits change only their own section', () => {
  it('replaces the bullets of one section and nothing else, LF', () => {
    const text = make('\n');
    const out = applyPersona(text, { sections: { Rules: list('Never schedule study over Weekend.', 'New rule.') } });
    expect(out).toBe(text.replace('- Write project facts into the class folder.', '- New rule.'));
  });

  it('adds and removes a row', () => {
    const text = make('\n');
    const added = applyPersona(text, { sections: { Goals: list('A', 'B', 'C') } });
    expect(parsePersona(added).sections.Goals).toEqual(list('A', 'B', 'C'));
    expect(added.startsWith(text.slice(0, text.indexOf('- CRS201')))).toBe(true);
    expect(added).toContain('- C\n\n## Do without asking');
    const removed = applyPersona(text, { sections: { 'Ask me first': list('Pay.') } });
    expect(removed).toBe(text.replace('- Send anything to a person.\n', ''));
  });

  it('writes new lines with the file line ending (CRLF) and keeps the BOM', () => {
    const text = make('\r\n', { bom: true });
    const out = applyPersona(text, { sections: { Rules: list('First.', 'Second.', 'Third.') } });
    expect(out).toBe(text.replace('- Never schedule study over Weekend.\r\n- Write project facts into the class folder.', '- First.\r\n- Second.\r\n- Third.'));
    expect(out.startsWith('﻿---')).toBe(true);
    expect(out.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });

  it('edits the persona text and keeps the blank line before the next heading', () => {
    const text = make('\r\n');
    const out = applyPersona(text, { sections: { Persona: prose('Brisk.\nOne line.\nThree.') } });
    expect(out).toBe(text.replace('Calm, practical study coach.\r\nShort messages.', 'Brisk.\r\nOne line.\r\nThree.'));
  });

  it('edits a prose list section as text', () => {
    const text = make('\n');
    const out = applyPersona(text, { sections: { 'Do without asking': prose('Read and draft.') } });
    expect(out).toBe(text.replace('Read, draft study plans and emails.', 'Read and draft.'));
  });

  it('keeps an unknown section and every other section when one is edited', () => {
    const text = make('\n', { extra: ['## Notes for me', 'Keep this exactly.'] });
    const out = applyPersona(text, { sections: { Goals: list('Only goal 2027-01-01.') } });
    expect(out).toContain('## Notes for me\nKeep this exactly.\n');
    expect(parsePersona(out).sections.Rules).toEqual(parsePersona(text).sections.Rules);
    expect(out.indexOf('## Goals')).toBeLessThan(out.indexOf('## Notes for me'));
  });

  it('edits the last section when the file has no final newline', () => {
    const text = make('\n', { trailing: false });
    const out = applyPersona(text, { sections: { 'Ask me first': list('Everything.') } });
    expect(out.endsWith('## Ask me first\n- Everything.')).toBe(true);
  });

  it('keeps the first bullet marker of the section', () => {
    const text = make('\n').replace('- Pay.', '- Pay.').replace(/^- (Send|Pay)/gm, '* $1');
    const out = applyPersona(text, { sections: { 'Ask me first': list('One', 'Two') } });
    expect(out).toContain('* One\n* Two');
  });

  it('empties a section without touching the next heading', () => {
    const text = make('\n');
    const out = applyPersona(text, { sections: { Rules: list() } });
    expect(out).toBe(text.replace('- Never schedule study over Weekend.\n- Write project facts into the class folder.\n', ''));
  });

  it('drops blank rows and trims bullets', () => {
    const out = applyPersona(make('\n'), { sections: { Rules: list('  a  ', '', '   ', 'b') } });
    expect(parsePersona(out).sections.Rules).toEqual(list('a', 'b'));
  });

  it('appends a missing section, and ignores an empty edit of a missing one', () => {
    const text = '---\nkind: owner\n---\n# Agent: X\n\n## Persona\nHi\n';
    expect(applyPersona(text, { sections: { Rules: list() } })).toBe(text);
    expect(applyPersona(text, { sections: { Rules: list('a') } })).toBe(`${text}\n## Rules\n- a\n`);
  });

  it('refuses an edit of another kind than the section was read as', () => {
    expect(() => applyPersona(make('\n'), { sections: { Goals: prose('x') } })).toThrow(/Goals/);
  });
});

describe('applyPersona: frontmatter settings', () => {
  it('rewrites one key line and keeps the order, the other lines, CRLF and the BOM', () => {
    const text = make('\r\n', { bom: true });
    const out = applyPersona(text, { settings: { wake_schedule: 'daily 08:00', wake_email: 'from:(x)' } });
    expect(out).toBe(text
      .replace('wake_schedule: daily 07:00; weekly sunday 18:00', 'wake_schedule: daily 08:00')
      .replace('wake_email: from:(examplecollege.edu)', 'wake_email: from:(x)'));
  });

  it('a blank value leaves the key line with no value', () => {
    const out = applyPersona(make('\n'), { settings: { wake_deadline_within: '' } });
    expect(out).toContain('\nwake_deadline_within:\n');
  });

  it('a value equal to the current one changes nothing', () => {
    const text = make('\n');
    expect(applyPersona(text, { settings: { skills: ' google-all, course-reader ' } })).toBe(text);
  });

  it('refuses a key the file has no line for, and a value with a line break', () => {
    expect(() => applyPersona('---\nkind: owner\n---\n## Persona\nx\n', { settings: { skills: 'a' } })).toThrow();
    expect(() => applyPersona(make('\n'), { settings: { skills: 'a\nb' } })).toThrow(/line break/);
  });

  it('applies settings and sections in one pass', () => {
    const out = applyPersona(make('\n'), { settings: { budget_runs_per_week: '3' }, sections: { Goals: list('G 2027-02-02') } });
    const doc = parsePersona(out);
    expect(doc.settings.budget_runs_per_week).toBe('3');
    expect(doc.sections.Goals).toEqual(list('G 2027-02-02'));
  });
});
