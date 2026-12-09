// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import FileViewer from './FileViewer';

// The editors and pdf.js are heavy and are not what this suite is about: it is
// about WHICH one a kind reaches. Each stub reports the props it was given.
vi.mock('./SimpleMonacoEditor', () => ({
  default: (p: { content: string; readOnly?: boolean }) => (
    <div data-testid="monaco" data-readonly={String(!!p.readOnly)}>{p.content}</div>
  ),
}));
vi.mock('../markdown/MarkdownEditor', () => ({
  default: (p: { content: string; readOnly?: boolean }) => (
    <div data-testid="markdown-editor" data-readonly={String(!!p.readOnly)}>{p.content}</div>
  ),
}));
vi.mock('./PdfViewer', () => ({
  default: (p: { url: string }) => <div data-testid="pdf" data-url={p.url} />,
}));

afterEach(cleanup);

const RAW = '/api/files/content?path=x&raw=1';
const DL = '/api/files/download?path=x';
const base = { rawUrl: RAW, downloadUrl: DL };

describe('FileViewer -- one renderer per kind', () => {
  it('text opens Monaco with the buffer, editable when a change handler is given', async () => {
    render(<FileViewer {...base} path="a/app.ts" kind="text" text={{ content: 'let x', onChange: () => {} }} />);
    const ed = await screen.findByTestId('monaco');
    expect(ed.textContent).toBe('let x');
    expect(ed.dataset.readonly).toBe('false');
  });

  it('text with no change handler is read-only', async () => {
    render(<FileViewer {...base} path="a/app.ts" kind="text" text={{ content: 'x' }} />);
    expect((await screen.findByTestId('monaco')).dataset.readonly).toBe('true');
  });

  it('markdown opens the markdown editor', async () => {
    render(<FileViewer {...base} path="n.md" kind="markdown" text={{ content: '# hi', onChange: () => {} }} />);
    expect((await screen.findByTestId('markdown-editor')).textContent).toBe('# hi');
  });

  it('an editable kind whose text is not loaded yet says so instead of opening an empty editor', () => {
    render(<FileViewer {...base} path="a.ts" kind="text" />);
    expect(screen.getByText(/loading/i)).toBeTruthy();
    expect(screen.queryByTestId('monaco')).toBeNull();
  });

  it('image is an <img> on the raw URL', () => {
    render(<FileViewer {...base} path="p/photo.jpg" kind="image" />);
    const img = screen.getByRole('img') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(RAW);
    expect(img.getAttribute('alt')).toBe('photo.jpg');
  });

  it('pdf hands the raw URL to the pdf viewer', async () => {
    render(<FileViewer {...base} path="b.pdf" kind="pdf" />);
    expect((await screen.findByTestId('pdf')).dataset.url).toBe(RAW);
  });

  it('video is a seekable <video controls preload="metadata"> on the raw URL', () => {
    const { container } = render(<FileViewer {...base} path="c.mp4" kind="video" />);
    const v = container.querySelector('video')!;
    expect(v.getAttribute('src')).toBe(RAW);
    expect(v.hasAttribute('controls')).toBe(true);
    expect(v.getAttribute('preload')).toBe('metadata');
  });

  it('audio is an <audio controls> on the raw URL', () => {
    const { container } = render(<FileViewer {...base} path="s.mp3" kind="audio" />);
    const a = container.querySelector('audio')!;
    expect(a.getAttribute('src')).toBe(RAW);
    expect(a.hasAttribute('controls')).toBe(true);
  });

  it('binary is a file card with name, size, kind and Download -- never an editor', () => {
    render(<FileViewer {...base} path="docs/report.docx" kind="binary" size={2048}
      text={{ content: 'PK\u0003\u0004 garbage', onChange: () => {} }} />);
    expect(screen.getByText('report.docx')).toBeTruthy();
    expect(screen.getByText('2.0 KB')).toBeTruthy();
    expect(screen.getByText('Binary file')).toBeTruthy();
    const link = screen.getByRole('link', { name: /download/i });
    expect(link.getAttribute('href')).toBe(DL);
    expect(screen.queryByTestId('monaco')).toBeNull();
    expect(screen.queryByTestId('markdown-editor')).toBeNull();
  });

  it('a host editor replaces the default for an editable kind only', async () => {
    const renderEditable = vi.fn(() => <div data-testid="host-editor" />);
    render(<FileViewer {...base} path="a.ts" kind="text" renderEditable={renderEditable} />);
    expect(screen.getByTestId('host-editor')).toBeTruthy();
    expect(renderEditable).toHaveBeenCalledWith('text');
    cleanup();
    renderEditable.mockClear();
    render(<FileViewer {...base} path="a.png" kind="image" renderEditable={renderEditable} />);
    expect(renderEditable).not.toHaveBeenCalled();
  });
});

describe('FileViewer peek variant (Quick Look)', () => {
  it('text is a read-only snippet, not an editor', () => {
    const { container } = render(
      <FileViewer {...base} variant="peek" path="a.ts" kind="text" text={{ content: 'abc' }} />,
    );
    expect(container.querySelector('pre')!.textContent).toBe('abc');
    expect(screen.queryByTestId('monaco')).toBeNull();
  });

  it('pdf is a card, not the pdf viewer', () => {
    render(<FileViewer {...base} variant="peek" path="b.pdf" kind="pdf" size={10} />);
    expect(screen.queryByTestId('pdf')).toBeNull();
    expect(screen.getByText('PDF document')).toBeTruthy();
  });

  it('video still plays from the raw URL', () => {
    const { container } = render(<FileViewer {...base} variant="peek" path="c.webm" kind="video" />);
    expect(container.querySelector('video')!.getAttribute('src')).toBe(RAW);
  });
});
