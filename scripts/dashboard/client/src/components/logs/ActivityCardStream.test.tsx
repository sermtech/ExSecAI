// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../../hooks/useEventStream', () => ({
  useEventStream: () => ({ events: [], connected: false }),
}));

import { ActivityCardStream } from './ActivityCardStream';

describe('ActivityCardStream loading (BUILD-06)', () => {
  it('a finished loop with a custom stream and no session URL is not stuck on loading', async () => {
    render(<ActivityCardStream taskName="" jsonlUrl={null} isRunning={false} fallbackLines={['hello from the loop log']} />);
    expect(await screen.findByText(/hello from the loop log/)).toBeTruthy();
    expect(screen.queryByText(/Loading activity/i)).toBeNull();
  });
});
