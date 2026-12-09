// @vitest-environment jsdom
/**
 * A Live Assist card's show_ui blocks (docs/plans/2026-10-08-generative-ui.md 4.4) are
 * drawn in its detail, through the one `UiBlocks` entry point. The renderer itself is
 * tested in components/generative-ui; here a marker names each block.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import DetailPanel from './DetailPanel';
import type { ActionCard } from '../../lib/types';
import type { UiBlock } from '../../lib/agent-activity-types';

vi.mock('../generative-ui/UiBlocks', () => ({
  default: ({ blocks }: { blocks?: UiBlock[] }) => <>{blocks?.map((b) => <div key={b.id} data-testid={`ui-${b.id}`}>{b.title}</div>)}</>,
}));

afterEach(cleanup);

const CARD: ActionCard = {
  cardId: 'card-1', chunkId: 'chunk-1', title: 'Q3 revenue', summary: 'Revenue was 1.2M.',
  fullContent: 'Revenue was 1.2M in Q3.', skillsUsed: [], timestamp: '2026-10-08T00:00:00Z',
};

function renderPanel(card: ActionCard) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <DetailPanel card={card} chunks={[]} />
    </QueryClientProvider>,
  );
}

describe('DetailPanel show_ui blocks', () => {
  it('draws the card\'s blocks', () => {
    renderPanel({ ...CARD, ui: [{ v: 1, id: 'ui-a', title: 'Q3 numbers', source: 'root = Stack([])' }] });
    expect(screen.getByTestId('ui-ui-a').textContent).toBe('Q3 numbers');
    expect(screen.getByText('Revenue was 1.2M in Q3.')).toBeTruthy();
  });

  it('a card without blocks draws none', () => {
    renderPanel(CARD);
    expect(screen.queryByTestId(/^ui-/)).toBeNull();
  });
});
