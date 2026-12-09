// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import HeaderTransport, { type HeaderTransportProps } from './HeaderTransport';

afterEach(cleanup);

function setup(over: Partial<HeaderTransportProps> = {}) {
  const props: HeaderTransportProps = {
    phoenixOn: false,
    phoenixLamp: 'off',
    phoenixTitle: 'Phoenix is off',
    onPhoenix: vi.fn(),
    recording: false,
    onRecord: vi.fn(async () => {}),
    ...over,
  };
  render(<HeaderTransport {...props} />);
  return {
    props,
    phoenix: screen.getByRole('button', { name: /^Hey Phoenix/ }),
    rec: screen.getByRole('button', { name: /^Record/ }),
  };
}

describe('HeaderTransport: two keys, one housing, no shared gesture', () => {
  it('groups the two keys as one control', () => {
    setup();
    const group = screen.getByRole('group', { name: 'Microphone controls' });
    expect(group.querySelectorAll('button')).toHaveLength(2);
  });

  it('a Phoenix click toggles Phoenix and never records', () => {
    const { props, phoenix } = setup();
    fireEvent.click(phoenix);
    expect(props.onPhoenix).toHaveBeenCalledTimes(1);
    expect(props.onRecord).not.toHaveBeenCalled();
  });

  it('a Rec click records and never touches Phoenix', async () => {
    const { props, rec } = setup();
    await act(async () => { fireEvent.click(rec); });
    expect(props.onRecord).toHaveBeenCalledTimes(1);
    expect(props.onPhoenix).not.toHaveBeenCalled();
  });

  it('keys are real buttons, so the keyboard reaches them (Enter/Space fire click)', () => {
    const { phoenix, rec } = setup();
    expect(phoenix.tagName).toBe('BUTTON');
    expect(rec.tagName).toBe('BUTTON');
    expect(phoenix.getAttribute('type')).toBe('button');
  });

  it('each key reports its own pressed state', () => {
    const { phoenix, rec } = setup({ phoenixOn: true, phoenixLamp: 'armed', recording: false });
    expect(phoenix.getAttribute('aria-pressed')).toBe('true');
    expect(rec.getAttribute('aria-pressed')).toBe('false');
  });

  it('Rec names what a click will do', () => {
    const idle = setup();
    expect(idle.rec.getAttribute('aria-label')).toMatch(/start/);
    cleanup();
    const live = setup({ recording: true });
    expect(live.rec.getAttribute('aria-label')).toMatch(/stop/);
    expect(live.rec.getAttribute('aria-pressed')).toBe('true');
  });

  it('a second Rec click while the first is still starting is ignored', async () => {
    let finish!: () => void;
    const onRecord = vi.fn(() => new Promise<void>((r) => { finish = r; }));
    const { rec } = setup({ onRecord });
    fireEvent.click(rec);
    fireEvent.click(rec);
    expect(onRecord).toHaveBeenCalledTimes(1);
    expect(rec.getAttribute('aria-busy')).toBe('true');
    await act(async () => { finish(); });
    expect(rec.getAttribute('aria-busy')).toBe('false');
  });

  it('the Phoenix lamp shows the lease state', () => {
    const { phoenix } = setup({ phoenixLamp: 'elsewhere' });
    expect(phoenix.querySelector('[data-lamp]')?.getAttribute('data-lamp')).toBe('elsewhere');
    expect(phoenix.getAttribute('aria-pressed')).toBe('false');
  });
});

describe('HeaderTransport: voice target slot', () => {
  it('renders the slot inside the microphone group, after the two keys', () => {
    setup({ voiceTarget: <span data-testid="slot">chip</span> });
    const group = screen.getByRole('group', { name: 'Microphone controls' });
    expect(group.lastElementChild).toBe(screen.getByTestId('slot'));
    expect(group.querySelectorAll('button')).toHaveLength(2);
  });
});
