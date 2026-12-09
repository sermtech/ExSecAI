import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import LessonSandboxBlock from './LessonSandboxBlock';
import { PREAMBLE_MARKER } from '../../../lib/sandbox/widgetSrcdoc';
import type { WidgetBlock, EmbedBlock } from '../../../lib/types/lesson';

// Locks the security contract carried over from the Space sandbox: a trusted
// interactive block gets the runtime preamble and NO sandbox attribute; an
// untrusted one is sandbox="allow-scripts" with no preamble; a url embed loads
// the external resource via src (no inline srcdoc).
describe('LessonSandboxBlock trust contract', () => {
  it('trusted widget -> srcdoc carries the runtime preamble, no sandbox attr', () => {
    const block: WidgetBlock = { id: 'w1', kind: 'widget', html: '<b>hi</b>', trust: 'trusted' };
    const m = renderToStaticMarkup(<LessonSandboxBlock block={block} />);
    expect(m).toContain('srcDoc=');
    expect(m).toContain(PREAMBLE_MARKER);
    expect(m).not.toContain('sandbox=');
  });

  it('untrusted widget -> sandbox="allow-scripts", no preamble, sandboxed badge', () => {
    const block: WidgetBlock = { id: 'w2', kind: 'widget', html: '<b>hi</b>', trust: 'untrusted' };
    const m = renderToStaticMarkup(<LessonSandboxBlock block={block} />);
    expect(m).toContain('sandbox="allow-scripts"');
    expect(m).not.toContain(PREAMBLE_MARKER);
    expect(m).toContain('sandboxed');
  });

  it('a block whose trust is not explicitly "trusted" is treated as untrusted', () => {
    // Fail-safe: an embed with inline html and no trust field must NOT get the
    // preamble or same-origin power.
    const block = { id: 'e0', kind: 'embed', html: '<b>x</b>' } as unknown as EmbedBlock;
    const m = renderToStaticMarkup(<LessonSandboxBlock block={block} />);
    expect(m).toContain('sandbox="allow-scripts"');
    expect(m).not.toContain(PREAMBLE_MARKER);
  });

  it('embed with a url -> iframe src, no inline srcdoc', () => {
    const block: EmbedBlock = { id: 'e1', kind: 'embed', url: 'https://example.com', trust: 'untrusted' };
    const m = renderToStaticMarkup(<LessonSandboxBlock block={block} />);
    expect(m).toContain('src="https://example.com"');
    expect(m).not.toContain('srcDoc=');
  });
});
