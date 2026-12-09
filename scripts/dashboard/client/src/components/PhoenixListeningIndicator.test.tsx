// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import PhoenixListeningIndicator from './PhoenixListeningIndicator';

afterEach(cleanup);

describe('PhoenixListeningIndicator', () => {
  it('renders nothing when inactive', () => {
    const { container } = render(<PhoenixListeningIndicator active={false} interim="hello" />);
    expect(container.firstChild).toBeNull();
  });

  it('shows the fallback label while capturing with no interim yet', () => {
    render(<PhoenixListeningIndicator active={true} interim="" />);
    expect(screen.getByRole('status').textContent).toContain('Phoenix listening...');
  });

  it('shows the live interim transcript when Phoenix is hearing speech', () => {
    render(<PhoenixListeningIndicator active={true} interim="what time is it" />);
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('what time is it');
    expect(status.getAttribute('aria-live')).toBe('polite');
  });
});
