// @vitest-environment jsdom
/**
 * BUILD-08 (calm redesign UI test, 2026-10-27): the Three.js workflow was
 * Halted, its phase "Core Engine" said "Running" and that phase's only branch
 * said "Failed". The phase now says what its branches and the halt say.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { WorkflowTimeline } from './WorkflowTimeline';
import type { WorkflowLoopGroup } from '../../lib/types';

afterEach(cleanup);

const group = {
  folder: 'test', name: 'Three.js', status: 'halted',
  phases: [{
    id: 'p1', name: 'Core Engine', status: 'running',
    branches: [{ id: 'l1', branchId: 'b1', branchName: 'Renderer', name: '[WF] Renderer', status: 'failed', agent: 'pi' }],
  }],
} as unknown as WorkflowLoopGroup;

describe('WorkflowTimeline phase status', () => {
  it('a halted run\'s phase with a failed branch reads Failed, not Running', () => {
    render(<MemoryRouter><WorkflowTimeline workflow={group} onSelectLoop={() => {}} onStartLoop={() => {}} onStopLoop={() => {}} /></MemoryRouter>);
    const phaseButton = screen.getByRole('button', { name: /Core Engine/ });
    expect(within(phaseButton).getByText('Failed')).toBeTruthy();
    expect(within(phaseButton).queryByText('Running')).toBeNull();
  });
});
