// @vitest-environment jsdom
/**
 * `show_ui` blocks through the REAL react-lang Renderer and the real component library
 * (docs/plans/2026-10-08-generative-ui.md 4.4). Charts are not asserted on: recharts draws
 * nothing at jsdom's zero size, which says nothing about the browser.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import UiBlockView, { BlockBoundary } from './UiBlockView';
import UiBlocks from './UiBlocks';
import type { UiBlock } from '../../lib/agent-activity-types';

afterEach(cleanup);

const previewProps: Array<{ filePath: string; readOnly?: boolean; getRawUrl: (p: string) => string }> = [];
vi.mock('../files/FilePreviewModal', () => ({
  FilePreviewModal: (p: { filePath: string; readOnly?: boolean; getRawUrl: (fp: string) => string }) => {
    previewProps.push(p);
    return <div data-testid="file-preview" data-path={p.filePath} />;
  },
}));

const block = (source: string, id = 'ui-1'): UiBlock => ({ v: 1, id, title: 'Inbox', source });

const INBOX = `root = Stack([c])
c = Card("Inbox", [r, t, l], "today")
r = Row([s1, s2])
s1 = Stat("Unread", "12", "+3 since noon", "warn")
s2 = Stat("Flagged", "2")
t = Table(["From", "Subject"], [["Ana", "Budget"], ["Bob", 7]])
l = List(["Reply to Ana", "File the receipt"], true)`;

describe('UiBlockView', () => {
  it('draws cards, stats, tables and lists from OpenUI source', () => {
    render(<UiBlockView blocks={[block(INBOX)]} />);
    expect(screen.getByText('Inbox')).toBeTruthy();
    expect(screen.getByText('today')).toBeTruthy();
    expect(screen.getByText('Unread')).toBeTruthy();
    expect(screen.getByText('12')).toBeTruthy();
    expect(screen.getByText('+3 since noon')).toBeTruthy();
    expect(screen.getByText('Budget')).toBeTruthy();
    expect(screen.getByText('7')).toBeTruthy();
    expect(screen.getByText('File the receipt').closest('ol')).toBeTruthy();
  });

  it('draws one block per entry, labelled by its title', () => {
    render(<UiBlockView blocks={[block(INBOX, 'a'), block('root = Stack([x])\nx = Text("second")', 'b')]} />);
    expect(screen.getAllByTestId('ui-block')).toHaveLength(2);
    expect(screen.getByText('second')).toBeTruthy();
  });

  it('a block that throws shows its error and source, and its neighbour still renders', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const Boom = () => { throw new Error('kaput'); };
    const b = block('root = Stack([])');
    render(
      <>
        <BlockBoundary block={b}><Boom /></BlockBoundary>
        <p>neighbour</p>
      </>,
    );
    expect(screen.getByTestId('ui-block-error').textContent).toContain('kaput');
    expect(screen.getByTestId('ui-block-error').textContent).toContain('root = Stack([])');
    expect(screen.getByText('neighbour')).toBeTruthy();
    spy.mockRestore();
  });
});

// Owner 2026-11-01: a link inside a table could not be clicked.
describe('links in blocks', () => {
  const LINKS = `root = Stack([t, x, l])
t = Table(["Name", "Link", "Count"], [["Docs", "[open](https://example.com/docs)", 3], ["Bare", "https://example.com/bare", 4]])
x = Text("More at [the site](https://example.com/site).")
l = List(["Read [the guide](https://example.com/guide)"])`;

  it('Table cells, Text and List items render clickable links that open a new tab', () => {
    render(<UiBlockView blocks={[block(LINKS)]} />);
    const open = screen.getByRole('link', { name: 'open' });
    expect(open.getAttribute('href')).toBe('https://example.com/docs');
    expect(open.getAttribute('target')).toBe('_blank');
    expect(open.closest('td')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'https://example.com/bare' }).closest('td')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'the site' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'the guide' }).closest('li')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
  });
});

// Option E (owner 2026-11-01): images and PDFs in chat, through the app's own viewer.
describe('FileCard', () => {
  const CARDS = `root = Stack([a, b])
a = FileCard("DOWNLOADS/chart.png", "The chart")
b = FileCard("DOWNLOADS/q3 report.pdf")`;

  it('an image shows its thumbnail from the raw route; another kind shows its name and kind', () => {
    render(<UiBlockView blocks={[block(CARDS)]} />);
    const img = screen.getByRole('img', { name: 'The chart' });
    expect(img.getAttribute('src')).toBe('/api/files/content?path=DOWNLOADS%2Fchart.png&raw=1');
    expect(screen.getByText('q3 report.pdf')).toBeTruthy();
    expect(screen.getByText('PDF document')).toBeTruthy();
  });

  it('a click opens the file viewer READ-ONLY on that path', () => {
    previewProps.length = 0;
    render(<UiBlockView blocks={[block(CARDS)]} />);
    expect(screen.queryByTestId('file-preview')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /q3 report\.pdf/ }));
    expect(screen.getByTestId('file-preview').getAttribute('data-path')).toBe('DOWNLOADS/q3 report.pdf');
    const last = previewProps[previewProps.length - 1];
    expect(last.readOnly).toBe(true);
    expect(last.getRawUrl('DOWNLOADS/q3 report.pdf')).toBe('/api/files/content?path=DOWNLOADS%2Fq3%20report.pdf&raw=1');
  });

  it('an image that fails to load says so, naming the path', () => {
    render(<UiBlockView blocks={[block(CARDS)]} />);
    fireEvent.error(screen.getByRole('img', { name: 'The chart' }));
    expect(screen.getByText(/Could not load DOWNLOADS\/chart\.png/)).toBeTruthy();
  });
});

describe('OpenUI dev inspector', () => {
  it('is suppressed by the flag react-lang reads when it loads', () => {
    expect((globalThis as Record<symbol, unknown>)[Symbol.for('openui.devtools.autoMount')]).toBe(true);
  });
});

describe('UiBlocks', () => {
  it('draws nothing without blocks', () => {
    const { container } = render(<UiBlocks blocks={undefined} />);
    expect(container.innerHTML).toBe('');
  });

  it('lazy-loads the view and draws the block', async () => {
    render(<UiBlocks blocks={[block(INBOX)]} />);
    expect(await screen.findByText('Unread')).toBeTruthy();
  });
});
