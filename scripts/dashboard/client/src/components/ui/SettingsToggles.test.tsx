// @vitest-environment jsdom
/**
 * The four small controls only the Settings page uses. P3 (design system): an
 * icon-only toggle must carry a name, a group of checkboxes is a named group,
 * and nothing about what each control calls changes.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { FeatureToggle } from './FeatureToggle';
import { ToggleButton } from './ToggleButton';
import { ContextCheckboxGrid } from './ContextCheckboxGrid';
import { SaveButton } from './SaveButton';

afterEach(cleanup);

describe('FeatureToggle', () => {
  it('is a switch named by its label, described by its description, reporting its state', () => {
    const onToggle = vi.fn();
    render(<FeatureToggle label="Post-Task Memory Flush" description="Save task insights" enabled onToggle={onToggle} />);
    const sw = screen.getByRole('switch', { name: 'Post-Task Memory Flush' });
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(sw.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.getElementById(sw.getAttribute('aria-describedby')!)?.textContent).toBe('Save task insights');
    fireEvent.click(sw);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('reports off and works without a description', () => {
    render(<FeatureToggle label="Notify on task failure" enabled={false} onToggle={() => {}} />);
    const sw = screen.getByRole('switch', { name: 'Notify on task failure' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(sw.getAttribute('aria-describedby')).toBeNull();
  });
});

describe('ToggleButton', () => {
  it('names what it toggles as well as the visible state word', () => {
    const onChange = vi.fn();
    render(<ToggleButton label="Heartbeat" enabled onChange={onChange} labels={{ on: 'Enabled', off: 'Disabled' }} />);
    const btn = screen.getByRole('button', { name: 'Heartbeat: Enabled' });
    expect(btn.textContent).toContain('Enabled');
    fireEvent.click(btn);
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe('ContextCheckboxGrid', () => {
  it('is a group named by its label; each checkbox is named by its context', () => {
    const onChange = vi.fn();
    render(
      <ContextCheckboxGrid
        label="Graph Tools Available"
        description="Which contexts get tools."
        values={{ task: true, chat: false, live_assist: true, council: false, subagent: false }}
        onChange={onChange}
      />,
    );
    const group = screen.getByRole('group', { name: 'Graph Tools Available' });
    expect(group).toBeTruthy();
    const live = screen.getByRole('checkbox', { name: 'live assist' }) as HTMLInputElement;
    expect(live.checked).toBe(true);
    expect((screen.getByRole('checkbox', { name: 'chat' }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(live);
    expect(onChange).toHaveBeenCalledWith('live_assist');
  });
});

describe('SaveButton', () => {
  it('is disabled until dirty and says when it is saving', () => {
    const onClick = vi.fn();
    const { rerender } = render(<SaveButton dirty={false} isPending={false} onClick={onClick} />);
    expect((screen.getByRole('button', { name: /save/i }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<SaveButton dirty isPending={false} onClick={onClick} />);
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    expect(onClick).toHaveBeenCalledTimes(1);
    rerender(<SaveButton dirty isPending onClick={onClick} />);
    expect(screen.getByRole('button', { name: /saving/i })).toBeTruthy();
  });
});
