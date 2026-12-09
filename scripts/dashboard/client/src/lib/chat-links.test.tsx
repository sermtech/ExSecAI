// @vitest-environment jsdom
/**
 * Chief's notices end every line with the chat's address, `[<kind>/<projectId>/<chatId>]`
 * (server fleet-updates.js / capabilities/fleet.js). `remarkChatHandles` turns each
 * into a link the chat renders as a chip that opens that chat (2026-11-09, Step 2).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import MarkdownView from '../components/markdown/MarkdownView';
import { remarkChatHandles, chatKeyOfHref } from './chat-links';

afterEach(cleanup);

function hrefs(md: string) {
  const { container } = render(<MarkdownView remarkPlugins={[remarkChatHandles]}>{md}</MarkdownView>);
  return { container, keys: Array.from(container.querySelectorAll('a')).map((a) => chatKeyOfHref(a.getAttribute('href') ?? '')) };
}

describe('remarkChatHandles', () => {
  it('links a workspace chat address to its navigator key, the rest of the line kept as text', () => {
    const { container, keys } = hrefs('- stopped running: fw-work / "Flake" [workspace/fw-work/ac-2]');
    expect(keys).toEqual(['fw-work/ac-2']);
    expect(container.querySelector('a')!.textContent).toBe('[workspace/fw-work/ac-2]');
    expect(container.textContent).toContain('stopped running: fw-work / "Flake"');
  });

  it('links a General chat address (ids carry dashes)', () => {
    expect(hrefs('errored: General / "Taxes" [general/general/chat-1762-ab3]').keys).toEqual(['general/chat-1762-ab3']);
  });

  it('links every address on a line', () => {
    expect(hrefs('two: [general/general/g1] and [workspace/ws1/ac-1]').keys).toEqual(['general/g1', 'ws1/ac-1']);
  });

  it('leaves a thread or a project handle alone (only chats open in the panel)', () => {
    const { container, keys } = hrefs('worker [thread/ws1/t1] in [workspace/ws1]');
    expect(keys).toEqual([]);
    expect(container.textContent).toContain('[thread/ws1/t1]');
  });

  it('leaves an address inside code alone', () => {
    const { keys } = hrefs('use `[general/general/g1]` as the handle');
    expect(keys).toEqual([]);
  });

  it('keeps an ordinary markdown link as it was', () => {
    const { container, keys } = hrefs('see [docs](https://example.com) and [workspace/ws1/ac-1]');
    expect(keys).toEqual([null, 'ws1/ac-1']);
    expect(container.querySelector('a[href="https://example.com"]')).not.toBeNull();
  });
});

describe('chatKeyOfHref', () => {
  it('is null for any href that is not a chat link', () => {
    expect(chatKeyOfHref('https://example.com')).toBeNull();
    expect(chatKeyOfHref('#top')).toBeNull();
  });

  // A model can write any link; a malformed escape must not throw during render.
  it('is null, not a throw, for a malformed chat href', () => {
    expect(chatKeyOfHref('#chat=%E0%A/x')).toBeNull();
  });
});
