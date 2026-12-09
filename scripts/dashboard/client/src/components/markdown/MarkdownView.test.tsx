// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import MarkdownView from './MarkdownView';

afterEach(cleanup);

describe('MarkdownView', () => {
  it('renders markdown', async () => {
    render(<MarkdownView>{'# A Heading\n\nsome **bold** text'}</MarkdownView>);
    expect(await screen.findByText('A Heading')).toBeTruthy();
    expect(screen.getByText('bold').tagName).toBe('STRONG');
  });

  it('renders GFM tables and task lists, which several surfaces rely on', async () => {
    render(<MarkdownView>{'| a | b |\n| - | - |\n| 1 | 2 |\n\n- [x] done\n'}</MarkdownView>);
    expect(await screen.findByRole('table')).toBeTruthy();
    expect(screen.getByRole('checkbox')).toBeTruthy();
  });

  // The styling contract. Seven surfaces render markdown and two of them used
  // `prose prose-sm dark:prose-invert`, which are Tailwind Typography classes
  // -- a plugin this project does not install and never has. The only prose
  // rule in the built CSS is `.prose-markdown`, so those two rendered with
  // browser defaults: oversized headings, no theme colour, no table borders.
  it('always carries the .prose-markdown class', () => {
    const { container } = render(<MarkdownView>hello</MarkdownView>);
    expect(container.querySelector('.prose-markdown')).toBeTruthy();
  });

  it('merges a caller className without dropping prose-markdown', () => {
    const { container } = render(<MarkdownView className="p-3 text-cap">hello</MarkdownView>);
    const el = container.querySelector('.prose-markdown');
    expect(el?.className).toContain('p-3');
    expect(el?.className).toContain('text-cap');
  });

  it('forwards a ref to the scrolling element', () => {
    let node: HTMLDivElement | null = null;
    render(<MarkdownView ref={(el: HTMLDivElement | null) => { node = el; }}>hello</MarkdownView>);
    expect(node).not.toBeNull();
    expect((node as unknown as HTMLElement).className).toContain('prose-markdown');
  });

  it('passes through div handlers, so a preview can stay double-clickable', () => {
    let hits = 0;
    const { container } = render(
      <MarkdownView onDoubleClick={() => { hits++; }}>hello</MarkdownView>,
    );
    const el = container.querySelector('.prose-markdown') as HTMLElement;
    el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(hits).toBe(1);
  });

  it('renders nothing harmful for empty content', () => {
    const { container } = render(<MarkdownView>{''}</MarkdownView>);
    expect(container.querySelector('.prose-markdown')).toBeTruthy();
  });
});

describe('MarkdownView caret', () => {
  it('adds the caret class only when asked, keeping prose-markdown', () => {
    const { container, rerender } = render(<MarkdownView>still typing</MarkdownView>);
    expect(container.querySelector('.prose-markdown-caret')).toBeNull();
    rerender(<MarkdownView caret>still typing</MarkdownView>);
    const el = container.querySelector('.prose-markdown');
    expect(el?.className).toContain('prose-markdown-caret');
  });

  // A block that is nothing but a link is a tap target: index.css gives it a 44px row
  // on a coarse pointer. A link in a sentence must stay inline text.
  describe('link-only rows (data-link-row)', () => {
    const rows = (md: string) => Array.from(
      render(<MarkdownView>{md}</MarkdownView>).container.querySelectorAll('[data-link-row]'),
    ).map((e) => e.tagName);

    it('marks a list item that is only a link', () => {
      expect(rows('- [One](https://a.test)\n- [Two](https://b.test)')).toEqual(['LI', 'LI']);
    });
    it('marks the paragraph of a loose list item and a lone link paragraph', () => {
      expect(rows('- [One](https://a.test)\n\n- [Two](https://b.test)')).toEqual(['P', 'P']);
      expect(rows('[Only](https://a.test)')).toEqual(['P']);
    });
    it('leaves a link inside a sentence, or beside a label, or beside another link, unmarked', () => {
      expect(rows('- See [One](https://a.test) now')).toEqual([]);
      expect(rows('- **Label:** [One](https://a.test)')).toEqual([]);
      expect(rows('- [One](https://a.test) [Two](https://b.test)')).toEqual([]);
      expect(rows('Read [this](https://a.test).')).toEqual([]);
    });
    it('does not mark anything when the surface is bare', () => {
      const { container } = render(<MarkdownView bare>{'- [One](https://a.test)'}</MarkdownView>);
      expect(container.querySelector('[data-link-row]')).toBeNull();
    });
  });
});

/*
 * Highlight `==text==` and GitHub alerts `> [!TYPE]` (spec D5, D6). The editor
 * can write both, so every read surface must show them. A sweep of 1080 real
 * documents changed none with these settings (2026-10-28).
 */
describe('MarkdownView highlight and callouts', () => {
  it('renders ==text== as a mark', () => {
    const { container } = render(<MarkdownView>{'remember ==this== today'}</MarkdownView>);
    expect(container.querySelector('mark')?.textContent).toBe('this');
  });

  it('leaves comparisons and = banners as written', () => {
    for (const md of ['a == b', 'if a == b and c == d', '===== QUERY: x =====', '====']) {
      const { container, unmount } = render(<MarkdownView>{md}</MarkdownView>);
      expect(container.querySelector('mark')).toBeNull();
      expect(container.textContent).toBe(md);
      unmount();
    }
  });

  it('renders each GitHub alert type as a callout', () => {
    for (const t of ['note', 'tip', 'important', 'warning', 'caution']) {
      const { container, unmount } = render(<MarkdownView>{`> [!${t.toUpperCase()}]\n> body text`}</MarkdownView>);
      const box = container.querySelector(`.markdown-alert-${t}`);
      expect(box).not.toBeNull();
      expect(box?.textContent).toContain('body text');
      unmount();
    }
  });

  it('keeps a plain quote a blockquote', () => {
    const { container } = render(<MarkdownView>{'> just a quote'}</MarkdownView>);
    expect(container.querySelector('blockquote')).not.toBeNull();
    expect(container.querySelector('.markdown-alert')).toBeNull();
  });
});

// show_ui blocks (Table cells, Text, List items) render through this, owner 2026-11-01:
// links in a table could not be clicked, so he had to ask for them again outside it.
describe('MarkdownView inline', () => {
  it('turns a markdown link into a link that opens in a new tab', () => {
    render(<MarkdownView inline>{'see [Docs](https://example.com/docs) now'}</MarkdownView>);
    const a = screen.getByRole('link', { name: 'Docs' });
    expect(a.getAttribute('href')).toBe('https://example.com/docs');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toContain('noopener');
  });

  it('turns a bare URL into a link', () => {
    render(<MarkdownView inline>{'https://example.com/x'}</MarkdownView>);
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://example.com/x');
  });

  it('keeps block syntax as literal text: a cell "1. First" is not a list', () => {
    const { container } = render(<MarkdownView inline>{'1. First'}</MarkdownView>);
    expect(container.textContent).toBe('1. First');
    for (const tag of ['ol', 'ul', 'h1', 'p', 'blockquote', 'pre', 'hr']) {
      expect(container.querySelector(tag)).toBeNull();
    }
  });

  it('keeps "- dash" and "# 3" literal too', () => {
    const { container } = render(<MarkdownView inline>{'- dash # 3'}</MarkdownView>);
    expect(container.textContent).toBe('- dash # 3');
    expect(container.querySelector('ul')).toBeNull();
  });

  it('carries no document styling', () => {
    const { container } = render(<MarkdownView inline>hello</MarkdownView>);
    expect(container.querySelector('.prose-markdown')).toBeNull();
  });

  // Reviewer, 2026-11-01: inline mode is LINKS ONLY. Anything else changed the text.
  it('keeps a Windows path byte for byte (no backslash escapes)', () => {
    const source = String.raw`E:\PROJECTS\my_dir\_x_.txt costs \$5`;
    expect(source).toContain('\\_x_');
    const { container } = render(<MarkdownView inline>{source}</MarkdownView>);
    expect(container.textContent).toBe(source);
  });

  it('keeps emphasis, strikethrough and code markers literal', () => {
    const { container } = render(<MarkdownView inline>{'a*b*c ~5 min~ **x** `y` ==hi== [^1]'}</MarkdownView>);
    expect(container.textContent).toBe('a*b*c ~5 min~ **x** `y` ==hi== [^1]');
  });

  it('draws no image: a cell never fetches a remote URL', () => {
    const { container } = render(<MarkdownView inline>{'![x](https://evil.example/p.png)'}</MarkdownView>);
    expect(container.querySelector('img')).toBeNull();
  });

  it('a link that is not http(s) or mailto is text, not a dead link', () => {
    const { container } = render(<MarkdownView inline>{'[file](DOWNLOADS/a.pdf) and [mail](mailto:a@b.c)'}</MarkdownView>);
    expect(screen.queryByRole('link', { name: 'file' })).toBeNull();
    expect(container.textContent).toBe('file and mail');
    expect(screen.getByRole('link', { name: 'mail' }).getAttribute('href')).toBe('mailto:a@b.c');
  });

  it('refuses a javascript: link', () => {
    render(<MarkdownView inline>{'[x](javascript:alert(1))'}</MarkdownView>);
    expect(screen.getByText('x').closest('a')?.getAttribute('href') ?? '').not.toContain('javascript');
  });
});
