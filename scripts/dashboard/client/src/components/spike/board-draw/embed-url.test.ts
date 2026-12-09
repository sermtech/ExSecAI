import { describe, it, expect } from 'vitest';
import { displayHost, resolveEmbed, validateBoardEmbeddable } from './embed-url';

describe('resolveEmbed', () => {
  it('turns every shape of YouTube link into the same embed src', () => {
    const urls = [
      'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
      'https://youtu.be/aqz-KE-bpKQ',
      'https://m.youtube.com/watch?v=aqz-KE-bpKQ',
      'https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ',
      'youtube.com/watch?v=aqz-KE-bpKQ',
    ];
    for (const url of urls) {
      const embed = resolveEmbed(url);
      expect(embed, url).toMatchObject({ ok: true, provider: 'youtube', src: 'https://www.youtube.com/embed/aqz-KE-bpKQ?enablejsapi=1' });
    }
  });

  it('keeps a start offset and gives a Short the portrait box', () => {
    expect(resolveEmbed('https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=90')).toMatchObject({
      ok: true, src: 'https://www.youtube.com/embed/aqz-KE-bpKQ?enablejsapi=1&start=90', width: 560, height: 315,
    });
    expect(resolveEmbed('https://www.youtube.com/shorts/abc123XYZ')).toMatchObject({ ok: true, width: 315, height: 560 });
  });

  it('builds the playlist form when the link carries a list id', () => {
    expect(resolveEmbed('https://www.youtube.com/playlist?list=PL1234567890')).toMatchObject({
      ok: true, src: 'https://www.youtube.com/embed/videoseries?list=PL1234567890&enablejsapi=1',
    });
  });

  it('resolves Vimeo to the player host', () => {
    expect(resolveEmbed('https://vimeo.com/76979871')).toMatchObject({
      ok: true, provider: 'vimeo', src: 'https://player.vimeo.com/video/76979871?api=1',
    });
    expect(resolveEmbed('https://player.vimeo.com/video/76979871')).toMatchObject({ ok: true, provider: 'vimeo' });
  });

  it('refuses X / Twitter with the COEP reason rather than drawing a dead card', () => {
    const embed = resolveEmbed('https://x.com/excalidraw/status/1683920951936991232');
    expect(embed.ok).toBe(false);
    if (embed.ok) throw new Error('unreachable');
    expect(embed.reason).toMatch(/Cross-Origin-Embedder-Policy/);
    expect(embed.reason).toMatch(/platform\.twitter\.com/);
  });

  it('refuses an empty or unrelated url', () => {
    expect(resolveEmbed('   ')).toMatchObject({ ok: false });
    expect(resolveEmbed('https://example.com/a-video.mp4')).toMatchObject({ ok: false });
  });
});

describe('validateBoardEmbeddable', () => {
  it('widens to the YouTube hostnames Excalidraw rejects', () => {
    expect(validateBoardEmbeddable('https://m.youtube.com/watch?v=x')).toBe(true);
    expect(validateBoardEmbeddable('https://music.youtube.com/watch?v=x')).toBe(true);
    expect(validateBoardEmbeddable('https://www.youtube-nocookie.com/embed/x')).toBe(true);
  });

  it('returns undefined for everything else, so Excalidraw keeps deciding', () => {
    // undefined, NOT false: embeddableURLValidator only short-circuits on a
    // boolean, so undefined delegates to the built-in allowlist. Returning false
    // here would silently REPLACE that list with ours.
    expect(validateBoardEmbeddable('https://www.youtube.com/watch?v=x')).toBeUndefined();
    expect(validateBoardEmbeddable('https://evil.example.com/')).toBeUndefined();
    expect(validateBoardEmbeddable('not a url')).toBeUndefined();
  });
});

describe('displayHost', () => {
  it('strips the www and survives a non-url', () => {
    expect(displayHost('https://www.nytimes.com/2026/09/19/x.html')).toBe('nytimes.com');
    expect(displayHost('docs.excalidraw.com')).toBe('docs.excalidraw.com');
  });
});
