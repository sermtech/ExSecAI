import { describe, expect, it } from 'vitest';

import { ApiError } from './base';
import * as icm from './icm';
import { icmEditProblem, icmProblem, kitName } from './icm';

describe('icmProblem', () => {
  it('maps 409 to a conflict, 422 to its errors, anything else to the message', () => {
    expect(icmProblem(new ApiError(409, JSON.stringify({ error: 'x', current: { sha256: 's' } })))).toEqual({ kind: 'conflict' });
    expect(icmProblem(new ApiError(422, JSON.stringify({ error: 'x', current: { errors: ['a', 'b'] } })))).toEqual({ kind: 'invalid', errors: ['a', 'b'] });
    expect(icmProblem(new Error('boom'))).toEqual({ kind: 'error', message: 'boom' });
  });

  it('icmEditProblem is its one-line text', () => {
    expect(icmEditProblem(new ApiError(422, JSON.stringify({ error: 'x', current: { errors: ['a', 'b'] } })))).toBe('a; b');
    expect(icmEditProblem(new ApiError(409, '{}'))).toMatch(/changed on disk/);
  });

  it('a 422 that names missing params carries them, the source defaults and the suggested id', () => {
    const body = { error: 'x', current: { errors: ['needs congregation'], missing_params: ['congregation'], source_defaults: { congregation: 'ask', size: null, tone: 'warm' }, suggest: 'de-slop-2' } };
    expect(icmProblem(new ApiError(422, JSON.stringify(body)))).toEqual({
      kind: 'invalid', errors: ['needs congregation'], missingParams: ['congregation'],
      sourceDefaults: { congregation: 'ask', size: null, tone: 'warm' }, suggest: 'de-slop-2',
    });
  });
});

describe('kitName', () => {
  it('the kit name is the folder name, the flow id without flow/', () => {
    // The FOLDER, not the id: the validator does not make them agree, and copy-step / new-flow name folders.
    expect(kitName({ path: 'E:\\skill\\kits\\lecture\\FLOW.md' })).toBe('lecture');
    expect(kitName({ path: 'E:/skill/kits/other-name/FLOW.md' })).toBe('other-name');
  });
  it('keeps no copy of the skill step-id rule: the next free id comes from `--as auto`', () => {
    expect('nextFreeStepId' in icm).toBe(false);
  });
});

describe('flow admin problems', () => {
  it('a 422 carries the projects and runs that use the flow', () => {
    const body = { error: 'x', current: { errors: ['1 project uses talks'], projects: ['/p/PROJECT.md'], runs: ['/p/runs/r'] } };
    expect(icmProblem(new ApiError(422, JSON.stringify(body)))).toEqual({
      kind: 'invalid', errors: ['1 project uses talks'], projects: ['/p/PROJECT.md'], runs: ['/p/runs/r'],
    });
  });
  it('a 409 says whether the new name already exists', () => {
    expect(icmProblem(new ApiError(409, JSON.stringify({ error: 'x', current: { exists: true } })))).toEqual({ kind: 'conflict', exists: true });
    expect(icmProblem(new ApiError(409, JSON.stringify({ error: 'x', current: { sha256: 's' } })))).toEqual({ kind: 'conflict' });
  });
});
