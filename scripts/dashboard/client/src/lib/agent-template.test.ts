import { describe, it, expect } from 'vitest';
import { newAgentTemplate } from './agent-template';
// Drift guard: the client skeleton must satisfy the SERVER's pack rules.
// @ts-expect-error -- plain JS server module without type declarations
import { validatePack } from '../../../../core/agent-pack-validate.js';

describe('newAgentTemplate', () => {
  it('passes the server pack validator with no findings', () => {
    const findings = validatePack({ slug: 'new-agent', agentText: newAgentTemplate('New Agent'), availableSkills: [], maxBodyChars: 24000 });
    expect(findings).toEqual([]);
  });

  it('puts the display name in the body heading', () => {
    expect(newAgentTemplate('Legal Reviewer')).toContain('# Agent: Legal Reviewer');
  });
});
