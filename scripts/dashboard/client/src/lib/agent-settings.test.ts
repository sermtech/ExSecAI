import { describe, it, expect } from 'vitest';
import { newAgentTemplate } from './agent-template';
import { AGENT_SETTING_FIELDS, AGENT_KINDS, readSettings, setSetting, settingsProblem } from './agent-settings';
// Drift guard: the form's key list, kinds and required/blank rules must be the SERVER's.
// @ts-expect-error -- plain JS server module without type declarations
import { PACK_KEYS, VALUE_REQUIRED_KEYS, KINDS, validatePack } from '../../../../core/agent-pack-validate.js';

const LF = newAgentTemplate('Helper');
const CRLF = LF.replace(/\n/g, '\r\n');
const lines = (text: string) => text.split(/\r?\n/);

describe('agent-settings drift against the server pack rules', () => {
  it('has one field per PACK_KEYS key, in the same order', () => {
    expect(AGENT_SETTING_FIELDS.map((f) => f.key)).toEqual(PACK_KEYS);
  });

  it('marks exactly the VALUE_REQUIRED_KEYS as required', () => {
    expect(AGENT_SETTING_FIELDS.filter((f) => f.required).map((f) => f.key).sort()).toEqual([...VALUE_REQUIRED_KEYS].sort());
  });

  it('offers exactly the server KINDS', () => {
    expect(AGENT_KINDS).toEqual(KINDS);
    expect(AGENT_SETTING_FIELDS.find((f) => f.key === 'kind')?.options).toEqual(KINDS);
  });

  it('uses the control the owner asked for on each field', () => {
    const type = (key: string) => AGENT_SETTING_FIELDS.find((f) => f.key === key)?.type;
    expect([type('kind'), type('private'), type('budget_runs_per_week'), type('color'), type('wake_schedule'), type('description')])
      .toEqual(['select', 'checkbox', 'number', 'color', 'text', 'text']);
    expect(AGENT_SETTING_FIELDS.find((f) => f.key === 'wake_schedule')?.hint).toBe('separate with ;');
  });

  it('the template reads back clean: every key present, no problem', () => {
    expect(settingsProblem(LF)).toBeNull();
    expect(Object.keys(readSettings(LF)).sort()).toEqual([...PACK_KEYS].sort());
  });
});

describe('setSetting', () => {
  it('changes only the edited line: every other line, key order and the body stay byte-identical', () => {
    const next = setSetting(LF, 'kind', 'owner');
    const before = lines(LF);
    const after = lines(next);
    expect(after.length).toBe(before.length);
    const changed = before.map((_l, i) => i).filter((i) => before[i] !== after[i]);
    expect(changed).toEqual([before.indexOf('kind: specialist')]);
    expect(after[changed[0]]).toBe('kind: owner');
    expect(next.slice(next.indexOf('\n---', 4))).toBe(LF.slice(LF.indexOf('\n---', 4)));
  });

  it('a blank value leaves "key:" with no trailing space; a filled blank key gets "key: value"', () => {
    expect(lines(setSetting(LF, 'description', ''))).toContain('description:');
    expect(lines(setSetting(LF, 'wake_schedule', 'daily 07:00; weekly sunday 18:00'))).toContain('wake_schedule: daily 07:00; weekly sunday 18:00');
  });

  it('keeps CRLF on every line when the file is CRLF, and LF when it is LF', () => {
    const crlf = setSetting(CRLF, 'budget_runs_per_week', '3');
    expect(crlf).toContain('budget_runs_per_week: 3\r\n');
    expect(crlf.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(crlf.replace('budget_runs_per_week: 3', 'budget_runs_per_week: 0')).toBe(CRLF);
    expect(setSetting(LF, 'private', 'true')).not.toContain('\r');
  });

  it('keeps a value that holds a colon or #, and leaves a body line that looks like a key alone', () => {
    const text = `${LF}\nkind: in the body\n`;
    const next = setSetting(text, 'kind', 'system');
    expect(next.endsWith('\nkind: in the body\n')).toBe(true);
    expect(readSettings(setSetting(LF, 'description', 'Mail: school #1')).description).toBe('Mail: school #1');
  });

  it('refuses a value with a line break, an unknown key, and a file without that key line', () => {
    expect(() => setSetting(LF, 'description', 'a\nb')).toThrow(/line break/);
    expect(() => setSetting(LF, 'harness', 'pi')).toThrow(/unknown key/);
    expect(() => setSetting('# no frontmatter\n', 'kind', 'owner')).toThrow(/frontmatter/);
    expect(() => setSetting(LF.replace('kind: specialist\n', ''), 'kind', 'owner')).toThrow(/no "kind:" line/);
  });

  it('a form edit still passes the server validator (schedule, private, budget, color)', () => {
    let text = LF;
    text = setSetting(text, 'wake_schedule', 'daily 07:00');
    text = setSetting(text, 'budget_runs_per_week', '2');
    text = setSetting(text, 'private', 'true');
    text = setSetting(text, 'color', '#0ea5e9');
    expect(validatePack({ slug: 'x', agentText: text, availableSkills: [], maxBodyChars: 24000 })).toEqual([]);
  });
});

describe('a byte-order mark before the frontmatter (the server reads the file the same way)', () => {
  const BOM = '\uFEFF' + LF;

  it('is not a problem for the form or for the server validator', () => {
    expect(settingsProblem(BOM)).toBeNull();
    expect(readSettings(BOM)).toEqual(readSettings(LF));
    expect(validatePack({ slug: 'helper', agentText: BOM, availableSkills: null, maxBodyChars: 8000 }))
      .toEqual(validatePack({ slug: 'helper', agentText: LF, availableSkills: null, maxBodyChars: 8000 }));
  });

  it('an edit keeps it, byte for byte', () => {
    expect(setSetting(BOM, 'color', '#112233')).toBe('\uFEFF' + setSetting(LF, 'color', '#112233'));
  });
});

describe('settingsProblem', () => {
  it('names why the form cannot be used: no block, a missing key, a repeated key', () => {
    expect(settingsProblem('# A')).toMatch(/frontmatter/);
    expect(settingsProblem(LF.replace('kind: specialist\n', ''))).toMatch(/kind/);
    expect(settingsProblem(LF.replace('kind: specialist\n', 'kind: specialist\nkind: owner\n'))).toMatch(/kind.*more than once/);
  });
});
