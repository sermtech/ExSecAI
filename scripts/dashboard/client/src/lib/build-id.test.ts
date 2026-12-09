import { describe, it, expect } from 'vitest';
import { isStaleBuild, DEV_BUILD_ID, CLIENT_BUILD_ID } from './build-id';

describe('isStaleBuild', () => {
  it('is stale when the server serves a different bundle', () => {
    expect(isStaleBuild('a1', 'b2')).toBe(true);
  });

  it('is current when the ids match', () => {
    expect(isStaleBuild('a1', 'a1')).toBe(false);
  });

  it('is not stale before the server has said which bundle it serves', () => {
    expect(isStaleBuild('a1', undefined)).toBe(false);
  });

  it('never calls the dev server stale, whatever dist holds', () => {
    expect(isStaleBuild(DEV_BUILD_ID, 'b2')).toBe(false);
  });

  it('compiles the dev id in outside a production build', () => {
    expect(CLIENT_BUILD_ID).toBe(DEV_BUILD_ID);
  });
});
