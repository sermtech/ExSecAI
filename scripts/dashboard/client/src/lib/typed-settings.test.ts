/**
 * The catalog-driven form: shape in, config out, and every refusal. Each refusal
 * is asserted against a value that WOULD have passed one field over, so a test
 * cannot go green because the whole form was rejected for some other reason.
 */
import { describe, it, expect } from 'vitest';

import { CATALOG, IF, PROBE, WRITE } from './node-catalog.fixture';
import {
  blankValue, configFromForm, formFromConfig, mergeTypedConfig, operandOf, type TypedForm,
} from './typed-settings';

const OPS = CATALOG.conditionOps;
const build = (form: TypedForm) => configFromForm(PROBE, form, OPS);
const OK: TypedForm = { body: 'hello', mode: 'fast' };

describe('formFromConfig', () => {
  it('holds a number as text, JSON as pretty text, rows as rows, and skips keys the type does not have', () => {
    const form = formFromConfig(PROBE, {
      body: 'b', mode: 'slow', retries: 3, dry: true, shape: { type: 'object' },
      values: { a: '{{ x }}', flag: true }, when: [{ left: '{{ a }}', op: 'gt', right: 5 }], stray: 'ignored',
    });
    expect(form['retries']).toBe('3');
    expect(form['dry']).toBe(true);
    expect(form['shape']).toBe('{\n  "type": "object"\n}');
    expect(form['values']).toEqual([{ name: 'a', value: '{{ x }}' }, { name: 'flag', value: 'true', raw: true }]);
    expect(form['when']).toEqual([{ left: '{{ a }}', op: 'gt', right: '5' }]);
    expect('stray' in form).toBe(false);
  });

  it('an absent optional setting stays absent (it is not set, not empty)', () => {
    expect(Object.keys(formFromConfig(PROBE, { body: 'b', mode: 'fast' }))).toEqual(['body', 'mode']);
  });

  it('a list operand becomes comma text', () => {
    const form = formFromConfig(PROBE, { body: 'b', mode: 'fast', when: [{ left: '{{ d }}', op: 'nthWeekdayOfMonth', right: [2, 4] }] });
    expect(form['when']).toEqual([{ left: '{{ d }}', op: 'nthWeekdayOfMonth', right: '2, 4' }]);
  });
});

describe('configFromForm: the round trip', () => {
  it('a loaded config comes back equal, including a kept non-text value and a list operand', () => {
    const config = {
      body: 'b', mode: 'slow', retries: 3, dry: false, tag: 't', rules: 'rules/a.md', shape: { type: 'object' },
      values: { a: '{{ x }}', flag: true, many: ['1', '2'] },
      when: [
        { left: '{{ a }}', op: 'gt', right: 5 },
        { left: '{{ a }}', op: 'exists' },
        { left: '{{ d }}', op: 'nthWeekdayOfMonth', right: [2, 4] },
        { left: '{{ a }}', op: 'equals', right: 'x' },
      ],
    };
    const { config: back, problems } = build(formFromConfig(PROBE, config));
    expect(problems).toEqual({});
    expect(back).toEqual(config);
  });

  it('editing the text of a kept non-text value replaces it with text', () => {
    const form = formFromConfig(PROBE, { body: 'b', mode: 'fast', values: { flag: true } });
    (form['values'] as { value: string }[])[0].value = 'yes';
    expect(build(form).config['values']).toEqual({ flag: 'yes' });
  });
});

describe('configFromForm: refusals', () => {
  it('a required setting that is absent is named', () => {
    const { problems } = build({ mode: 'fast' });
    expect(problems).toEqual({ body: ['Body is required.'] });
  });

  it('a required text that is only spaces is refused, an optional one may be left out but not left empty', () => {
    expect(build({ ...OK, body: '   ' }).problems['body']).toEqual(['Body is required.']);
    expect(build({ ...OK, tag: '' }).problems['tag']).toEqual(['Tag is empty: fill it in or remove it.']);
    expect(build({ ...OK, tag: 'x' }).problems).toEqual({});
  });

  it('a number box must hold a number', () => {
    expect(build({ ...OK, retries: 'three' }).problems['retries']?.[0]).toMatch(/not a number/);
    expect(build({ ...OK, retries: '' }).problems['retries']?.[0]).toMatch(/not a number/);
    const ok = build({ ...OK, retries: ' 4 ' });
    expect(ok.problems).toEqual({});
    expect(ok.config['retries']).toBe(4);
  });

  it('a choice must be one of the declared choices', () => {
    expect(build({ ...OK, mode: 'warp' }).problems['mode']?.[0]).toMatch(/fast, slow/);
  });

  it('json-schema must parse, and must be an object', () => {
    expect(build({ ...OK, shape: '{"type":' }).problems['shape']?.[0]).toMatch(/Not valid JSON/);
    expect(build({ ...OK, shape: '[1]' }).problems['shape']?.[0]).toMatch(/JSON object/);
    expect(build({ ...OK, shape: '"text"' }).problems['shape']?.[0]).toMatch(/JSON object/);
    const ok = build({ ...OK, shape: '{"type":"object"}' });
    expect(ok.problems).toEqual({});
    expect(ok.config['shape']).toEqual({ type: 'object' });
  });

  it('fields: at least one, legal unique names', () => {
    expect(build({ ...OK, values: [] }).problems['values']).toEqual(['Add at least one field.']);
    expect(build({ ...OK, values: [{ name: '', value: 'x' }] }).problems['values']?.[0]).toMatch(/not a usable name/);
    expect(build({ ...OK, values: [{ name: '2x', value: 'x' }] }).problems['values']?.[0]).toMatch(/not a usable name/);
    expect(build({ ...OK, values: [{ name: 'a', value: '1' }, { name: 'a', value: '2' }] }).problems['values']?.[0]).toMatch(/used twice/);
    expect(build({ ...OK, values: [{ name: 'a-b_c', value: '1' }] }).problems).toEqual({});
  });

  it('conditions: rows, operator, left, and an operand shaped by the operator', () => {
    const cond = (row: { left: string; op: string; right: string }) => build({ ...OK, when: [row] }).problems['when'] ?? [];
    expect(build({ ...OK, when: [] }).problems['when']).toEqual(['Add at least one condition.']);
    expect(cond({ left: '{{ a }}', op: '', right: '' })[0]).toMatch(/pick an operator/);
    expect(cond({ left: ' ', op: 'exists', right: '' })[0]).toMatch(/left side/);
    expect(cond({ left: '{{ a }}', op: 'equals', right: '' })[0]).toMatch(/needs a value/);
    expect(cond({ left: '{{ a }}', op: 'gt', right: 'lots' })[0]).toMatch(/needs a number/);
    expect(cond({ left: '{{ a }}', op: 'nthWeekdayOfMonth', right: '2, 9' })[0]).toMatch(/1 to 5/);
    expect(cond({ left: '{{ a }}', op: 'nthWeekdayOfMonth', right: '' })[0]).toMatch(/1 to 5/);
    expect(cond({ left: '{{ a }}', op: 'nthWeekdayOfMonth', right: 'two' })[0]).toMatch(/1 to 5/);
    // the same shapes, made valid, pass -- so the refusals above are about the operand only.
    expect(cond({ left: '{{ a }}', op: 'gt', right: '5' })).toEqual([]);
    expect(cond({ left: '{{ a }}', op: 'gt', right: '{{ limit }}' })).toEqual([]);
    expect(cond({ left: '{{ a }}', op: 'nthWeekdayOfMonth', right: '2, 4' })).toEqual([]);
    expect(cond({ left: '{{ a }}', op: 'exists', right: 'ignored' })).toEqual([]);
  });

  it('a no-operand operator never writes a right side, a numeric one writes a number', () => {
    const cfg = build({
      ...OK,
      when: [{ left: '{{ a }}', op: 'exists', right: 'stale' }, { left: '{{ a }}', op: 'gt', right: '7' }],
    }).config['when'];
    expect(cfg).toEqual([{ left: '{{ a }}', op: 'exists' }, { left: '{{ a }}', op: 'gt', right: 7 }]);
  });

  it('reports every problem, keyed by setting, not just the first', () => {
    const { problems } = build({ body: '', mode: 'warp', retries: 'x' });
    expect(Object.keys(problems).sort()).toEqual(['body', 'mode', 'retries']);
  });
});

describe('typed nodes may add and remove OPTIONAL settings only', () => {
  it('removing an optional key drops it from the config, adding one puts it in', () => {
    const before = formFromConfig(WRITE, { prompt: 'p', output: 'json', schema: { type: 'object' } });
    const without = { ...before };
    delete without['schema'];
    expect(configFromForm(WRITE, without, OPS).config).toEqual({ prompt: 'p', output: 'json' });
    expect(configFromForm(WRITE, { ...without, model: 'a/b' }, OPS).config).toEqual({ prompt: 'p', output: 'json', model: 'a/b' });
  });

  it('removing a required key is a problem, not a silent default', () => {
    expect(configFromForm(WRITE, {}, OPS).problems['prompt']).toEqual(['Prompt is required.']);
    expect(configFromForm(IF, { combinator: 'and' }, OPS).problems['conditions']).toEqual(['Conditions is required.']);
  });

  it('blankValue gives each kind a value the form can render', () => {
    expect(blankValue(PROBE.settings['dry'])).toBe(false);
    expect(blankValue(PROBE.settings['values'])).toEqual([{ name: '', value: '' }]);
    expect(blankValue(PROBE.settings['when'])).toEqual([{ left: '', op: '', right: '' }]);
    expect(blankValue(PROBE.settings['mode'])).toBe('fast');
    expect(blankValue(PROBE.settings['shape'])).toBe('{}');
    expect(blankValue(PROBE.settings['tag'])).toBe('');
  });
});

describe('mergeTypedConfig', () => {
  it('replaces the type\'s settings, deletes a removed one, and leaves a key the type does not own for the loader to refuse', () => {
    const merged = mergeTypedConfig(WRITE, { prompt: 'old', model: 'x/y', extra: 1 }, { prompt: 'new' });
    expect(merged).toEqual({ extra: 1, prompt: 'new' });
  });
});

describe('operandOf', () => {
  it('reads the catalog, and is null for an operator it does not list', () => {
    expect(operandOf(OPS, 'gt')).toBe('number');
    expect(operandOf(OPS, 'isToday')).toBe('none');
    expect(operandOf(OPS, 'bogus')).toBeNull();
  });
});
