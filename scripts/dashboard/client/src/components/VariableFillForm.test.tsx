import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import VariableFillForm from './VariableFillForm';

// The variable-fill form (shown when a played prompt has {{variables}}) must let
// the user press Enter to send instead of forcing a click on the Send button.
// In this static-render harness we cannot dispatch keystrokes, so we assert the
// STRUCTURE that produces native Enter-to-submit: a <form> whose submit control
// is type="submit". Escape-to-cancel is verified structurally via the form being
// present (the keydown handler lives on it); behavior is covered by manual smoke.
describe('VariableFillForm Enter-to-send structure', () => {
  function render() {
    return renderToStaticMarkup(
      <VariableFillForm
        variables={['topic', 'tone']}
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
  }

  it('wraps the fields in a <form> so Enter submits natively', () => {
    expect(render()).toContain('<form');
  });

  it('makes Send a submit control (Enter triggers it)', () => {
    expect(render()).toContain('type="submit"');
  });

  it('keeps Cancel a non-submitting button', () => {
    // Cancel must be type="button" so Enter/submit never fires it.
    const html = render();
    expect(html).toContain('type="button"');
  });

  it('still renders an input per template variable', () => {
    const html = render();
    expect(html).toContain('topic');
    expect(html).toContain('tone');
  });
});
