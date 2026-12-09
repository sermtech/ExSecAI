// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { Field, Input, Select, Textarea } from './Field';

afterEach(cleanup);

describe('Field wiring', () => {
  it('label htmlFor equals the control id', () => {
    render(<Field label="Name"><Input /></Field>);
    const input = screen.getByLabelText('Name');
    expect(input.id).toBeTruthy();
    expect(screen.getByText('Name').closest('label')?.getAttribute('for')).toBe(input.id);
  });

  it('label carries the shared label classes', () => {
    render(<Field label="Name"><Input /></Field>);
    const cls = screen.getByText('Name').closest('label')!.className;
    for (const c of ['block', 'text-body', 'font-medium', 'text-fg-2', 'mb-1']) expect(cls).toContain(c);
  });

  it('aria-describedby lists exactly the ids that exist', () => {
    const { rerender } = render(<Field label="A"><Input /></Field>);
    expect(screen.getByLabelText('A').getAttribute('aria-describedby')).toBeNull();

    rerender(<Field label="A" help="h"><Input /></Field>);
    let el = screen.getByLabelText('A');
    expect(el.getAttribute('aria-describedby')).toBe(`${el.id}-help`);

    rerender(<Field label="A" error="e"><Input /></Field>);
    el = screen.getByLabelText('A');
    expect(el.getAttribute('aria-describedby')).toBe(`${el.id}-error`);

    rerender(<Field label="A" help="h" error="e"><Input /></Field>);
    el = screen.getByLabelText('A');
    expect(el.getAttribute('aria-describedby')).toBe(`${el.id}-help ${el.id}-error`);
    expect(screen.getByText('h').id).toBe(`${el.id}-help`);
    expect(screen.getByText('e').id).toBe(`${el.id}-error`);
    expect(screen.getByText('h').className).toContain('text-fg-muted');
    expect(screen.getByText('e').className).toContain('text-err');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('error sets aria-invalid and border-err', () => {
    render(<Field label="A" error="bad"><Input /></Field>);
    const el = screen.getByLabelText('A');
    expect(el.getAttribute('aria-invalid')).toBe('true');
    expect(el.className).toContain('border-err');
  });

  it('no error means no aria-invalid and the normal border', () => {
    render(<Field label="A"><Input /></Field>);
    const el = screen.getByLabelText('A');
    expect(el.getAttribute('aria-invalid')).toBeNull();
    expect(el.className).toContain('border-line-strong');
    expect(el.className).not.toContain('border-err');
  });

  it('required puts required on the control and an aria-hidden asterisk', () => {
    render(<Field label="A" required><Input /></Field>);
    expect((screen.getByLabelText(/^A/) as HTMLInputElement).required).toBe(true);
    const star = screen.getByText('*');
    expect(star.getAttribute('aria-hidden')).toBe('true');
  });

  it('explicit props on the control override the context', () => {
    render(
      <Field label="A" help="h" error="e">
        <Input id="mine" aria-describedby="x" aria-invalid={false} />
      </Field>,
    );
    const el = document.getElementById('mine')!;
    expect(el.getAttribute('aria-describedby')).toBe('x');
    expect(el.getAttribute('aria-invalid')).toBe('false');
    expect(screen.getByText('A').closest('label')?.getAttribute('for')).not.toBe('mine');
  });

  it('works for Select and Textarea', () => {
    render(
      <>
        <Field label="S" error="e"><Select><option>a</option></Select></Field>
        <Field label="T" error="e"><Textarea /></Field>
      </>,
    );
    expect(screen.getByLabelText('S').tagName).toBe('SELECT');
    expect(screen.getByLabelText('T').tagName).toBe('TEXTAREA');
    expect(screen.getByLabelText('T').getAttribute('aria-invalid')).toBe('true');
  });
});

describe('touch sizing (Rule Y3, H2)', () => {
  it('Input and Select have coarse:text-lead and coarse:min-h-11', () => {
    render(<><Input data-testid="i" /><Select data-testid="s"><option>a</option></Select></>);
    for (const id of ['i', 's']) {
      const cls = screen.getByTestId(id).className;
      expect(cls).toContain('coarse:text-lead');
      expect(cls).toContain('coarse:min-h-11');
      expect(cls).toContain('h-8');
      expect(cls).toContain('text-body');
    }
  });

  it('Textarea has coarse:text-lead and no fixed height', () => {
    render(<Textarea data-testid="t" />);
    const cls = screen.getByTestId('t').className;
    expect(cls).toContain('coarse:text-lead');
    expect(cls).toContain('py-1.5');
    expect(cls).not.toMatch(/(^|\s)h-\d/);
  });
});

describe('standalone and className', () => {
  it('renders outside a Field with no aria-describedby, id, or aria-invalid', () => {
    render(<><Input data-testid="i" /><Select data-testid="s" /><Textarea data-testid="t" /></>);
    for (const id of ['i', 's', 't']) {
      const el = screen.getByTestId(id);
      expect(el.getAttribute('aria-describedby')).toBeNull();
      expect(el.getAttribute('aria-invalid')).toBeNull();
    }
  });

  it('invalid prop works standalone', () => {
    render(<Input data-testid="i" invalid />);
    const el = screen.getByTestId('i');
    expect(el.className).toContain('border-err');
    expect(el.getAttribute('aria-invalid')).toBe('true');
  });

  it('caller className comes last', () => {
    render(<Input data-testid="i" className="mine" />);
    const cls = screen.getByTestId('i').className.split(' ');
    expect(cls[cls.length - 1]).toBe('mine');
  });

  it('forwards ref', () => {
    let node: HTMLInputElement | null = null;
    render(<Input ref={(n) => { node = n; }} />);
    expect(node).toBeInstanceOf(HTMLInputElement);
  });
});
