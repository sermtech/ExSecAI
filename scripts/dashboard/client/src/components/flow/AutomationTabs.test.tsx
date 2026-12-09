// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

import AutomationTabs from './AutomationTabs';

afterEach(cleanup);

describe('AutomationTabs', () => {
  it('offers the canvas and the four panels, marking the current one', () => {
    render(<AutomationTabs view="plan" onChange={vi.fn()} />);
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Canvas', 'When', 'Plan', 'Runs', 'Files']);
    expect(screen.getByRole('tab', { name: 'Plan' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Canvas' }).getAttribute('aria-selected')).toBe('false');
  });

  it('on a phone offers Steps first, in a segmented control, when asked', () => {
    render(<AutomationTabs view="steps" onChange={vi.fn()} segmented views={['steps', 'canvas', 'runs']} />);
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Steps', 'Canvas', 'Runs']);
    expect(screen.getByRole('tab', { name: 'Steps' }).getAttribute('aria-selected')).toBe('true');
  });

  it('reports the view chosen', () => {
    const onChange = vi.fn();
    render(<AutomationTabs view="canvas" onChange={onChange} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Files' }));
    expect(onChange).toHaveBeenCalledWith('files');
  });
});
