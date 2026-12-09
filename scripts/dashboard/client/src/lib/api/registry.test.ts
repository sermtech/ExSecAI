// @vitest-environment jsdom
/**
 * LIBA-02 (client half): several ClawHub owners may publish one slug, and
 * ClawHub refuses the bare slug with 409 AMBIGUOUS_SKILL_SLUG. The server now
 * gives every list item a `ref` (`@owner/slug`), and every per-skill call must
 * address the skill by it -- encoded as ONE path segment, and as the install
 * body's `slug`.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  fetchRegistrySkill, fetchSkillVersions, previewSkillContent, installRegistrySkill, registryRef,
} from './registry';

afterEach(() => vi.unstubAllGlobals());

function stubFetch(body: unknown = {}) {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('registry calls address a skill by its ref', () => {
  it('detail puts @owner/slug in one encoded path segment', async () => {
    const f = stubFetch();
    await fetchRegistrySkill('@steipete/sonoscli', 'clawhub');
    expect(f.mock.calls[0][0]).toBe('/api/registry/skills/%40steipete%2Fsonoscli?registry=clawhub');
  });

  it('versions and preview do the same', async () => {
    const f = stubFetch({ versions: [], content: '' });
    await fetchSkillVersions('@steipete/sonoscli');
    await previewSkillContent('@steipete/sonoscli', 'clawhub');
    expect(f.mock.calls[0][0]).toBe('/api/registry/skills/%40steipete%2Fsonoscli/versions');
    expect(f.mock.calls[1][0]).toBe('/api/registry/skills/%40steipete%2Fsonoscli/preview?registry=clawhub');
  });

  it('install sends the ref as the body slug', async () => {
    const f = stubFetch({ ok: true });
    await installRegistrySkill('@steipete/sonoscli', undefined, 'clawhub');
    expect(f.mock.calls[0][0]).toBe('/api/registry/install');
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ slug: '@steipete/sonoscli', registry: 'clawhub' });
  });
});

describe('registryRef', () => {
  it('a ClawHub item is addressed by its ref', () => {
    expect(registryRef({ slug: 'sonoscli', ref: '@steipete/sonoscli' })).toBe('@steipete/sonoscli');
  });

  it('a ClawHub-core item, and a lock entry written before refs existed, by the slug', () => {
    expect(registryRef({ slug: 'web-search' })).toBe('web-search');
  });
});
