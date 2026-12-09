// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { RotateCw, Trash2 } from 'lucide-react';
import { ListRow } from './ListRow';
import { Button } from './Button';

afterEach(cleanup);

// jsdom has no matchMedia; DropdownMenu's open animation asks for reduced motion.
beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

const cls = (el: HTMLElement) => (el.getAttribute('class') ?? '').split(/\s+/);

describe('ListRow', () => {
  it('puts the title on a title attribute so a truncated name stays readable', () => {
    render(<ListRow title="coolify-proxy" subtitle="running" />);
    const t = screen.getByText('coolify-proxy');
    expect(t.getAttribute('title')).toBe('coolify-proxy');
    expect(cls(t)).toEqual(expect.arrayContaining(['truncate', 'text-body', 'text-fg']));
    expect(cls(screen.getByText('running'))).toEqual(expect.arrayContaining(['truncate', 'text-cap', 'text-fg-2']));
  });

  it('has the row layout classes', () => {
    const { container } = render(<ListRow title="A" />);
    expect(cls(container.firstElementChild as HTMLElement)).toEqual(
      expect.arrayContaining(['flex', 'items-center', 'gap-3', 'min-h-12', 'coarse:min-h-14', 'px-3', 'border-t', 'border-line', 'first:border-t-0']),
    );
  });

  it('renders leading and primary', () => {
    render(<ListRow title="A" leading={<i data-testid="dot" />} primary={<Button>Stop</Button>} />);
    expect(screen.getByTestId('dot')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  });

  it('has no overflow trigger when actions are empty or absent', () => {
    render(<ListRow title="A" />);
    render(<ListRow title="B" actions={[]} />);
    expect(screen.queryByRole('button', { name: /More actions/ })).toBeNull();
  });

  it('names the overflow trigger after the row', () => {
    render(<ListRow title="svc" actions={[{ label: 'Restart', onSelect: () => {} }]} />);
    expect(screen.getByRole('button', { name: 'More actions for svc' })).toBeTruthy();
  });

  it('lists actions, calls onSelect once, and closes', () => {
    const onSelect = vi.fn();
    render(<ListRow title="svc" actions={[{ label: 'Restart', icon: RotateCw, onSelect }, { label: 'Logs', onSelect: () => {} }]} />);
    expect(screen.queryByText('Restart')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for svc' }));
    expect(screen.getByText('Logs')).toBeTruthy();
    fireEvent.click(screen.getByText('Restart'));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Restart')).toBeNull();
  });

  it('marks a danger action text-err', () => {
    render(<ListRow title="svc" actions={[{ label: 'Delete', icon: Trash2, onSelect: () => {}, danger: true }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions for svc' }));
    expect(cls(screen.getByText('Delete').closest('button') as HTMLElement)).toContain('text-err');
  });

  it('does not fire a disabled action', () => {
    const onSelect = vi.fn();
    render(<ListRow title="svc" actions={[{ label: 'Edit', onSelect, disabled: true }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions for svc' }));
    const item = screen.getByText('Edit').closest('button') as HTMLButtonElement;
    expect(item.disabled).toBe(true);
    fireEvent.click(item);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('fires onClick from the text block only, not from primary or overflow', () => {
    const onClick = vi.fn();
    const onPrimary = vi.fn();
    render(
      <ListRow
        title="svc"
        subtitle="sub"
        onClick={onClick}
        primary={<Button onClick={onPrimary}>Stop</Button>}
        actions={[{ label: 'Restart', onSelect: () => {} }]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    fireEvent.click(screen.getByRole('button', { name: 'More actions for svc' }));
    expect(onClick).not.toHaveBeenCalled();
    expect(onPrimary).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('sub'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('renders the text block as a plain element when there is no onClick', () => {
    render(<ListRow title="svc" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('never nests an interactive element inside a button', () => {
    const { container } = render(
      <ListRow
        title="svc"
        onClick={() => {}}
        primary={<Button>Stop</Button>}
        actions={[{ label: 'Restart', onSelect: () => {} }]}
      />,
    );
    for (const b of container.querySelectorAll('button')) {
      expect(b.querySelector('button,a,input,select,textarea,[role="button"]')).toBeNull();
    }
    expect(container.querySelectorAll('button').length).toBe(3);
  });
});
