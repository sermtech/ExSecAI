// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

vi.mock('../../hooks/useCaptures', () => ({
  useCaptureDevices: () => ({ data: [{ deviceId: 'd1', name: 'Desk PC' }, { deviceId: 'd2', name: 'iPhone' }] }),
}));

import CaptureDevicePicker from './CaptureDevicePicker';

afterEach(cleanup);

const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

function mount() {
  const onChoose = vi.fn();
  const onCancel = vi.fn();
  render(<CaptureDevicePicker suggested="  Laptop " onChoose={onChoose} onCancel={onCancel} />);
  return { onChoose, onCancel, dialog: screen.getByRole('dialog', { name: 'Which device is this?' }) };
}

describe('CaptureDevicePicker behaviour', () => {
  it('picking an existing device resolves to its name', () => {
    const { onChoose } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Desk PC' }));
    expect(onChoose).toHaveBeenCalledWith('Desk PC');
  });

  it('submitting the field resolves to the trimmed name, and an empty one cannot be submitted', () => {
    const { onChoose } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Use this' }));
    expect(onChoose).toHaveBeenCalledWith('Laptop');
    fireEvent.change(screen.getByRole('textbox', { name: 'New device name' }), { target: { value: '   ' } });
    expect((screen.getByRole('button', { name: 'Use this' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('Cancel, Escape and the scrim all cancel; a click inside the panel does not', () => {
    const { onCancel, dialog } = mount();
    fireEvent.click(dialog);
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(dialog.parentElement!);
    expect(onCancel).toHaveBeenCalledTimes(3);
  });
});

describe('CaptureDevicePicker design system', () => {
  it('sits on the named overlay layer, and its panel is opaque in every theme', () => {
    const { dialog } = mount();
    const scrim = cls(dialog.parentElement!);
    expect(scrim).toContain('z-overlay');
    expect(scrim).not.toContain('z-[60]');
    // --bg-secondary is translucent in most themes; layered over the solid --bg-primary it is not.
    expect(cls(dialog)).toContain('[background:linear-gradient(var(--bg-secondary),var(--bg-secondary)),var(--bg-primary)]');
  });

  it('the name field is 16px and 44px tall on a finger, so iOS does not zoom', () => {
    mount();
    expect(cls(screen.getByRole('textbox', { name: 'New device name' }))).toEqual(expect.arrayContaining(['coarse:text-lead', 'coarse:min-h-11']));
  });

  it('Cancel and Use this are 44px on a finger', () => {
    mount();
    expect(cls(screen.getByRole('button', { name: 'Cancel' }))).toEqual(expect.arrayContaining(['coarse:min-h-11', 'coarse:min-w-11']));
    expect(cls(screen.getByRole('button', { name: 'Use this' }))).toEqual(expect.arrayContaining(['coarse:min-h-11', 'bg-accent', 'text-on-accent']));
  });
});
