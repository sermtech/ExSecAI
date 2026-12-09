import { describe, it, expect } from 'vitest';

import { asUrl, detectFromText, imageDraftFromDataUrl, titleFromUrl } from './detectCard';

/**
 * Paste is the only gesture this board has, so "what kind of card is this" is
 * the one decision that must not be wrong. Every case here is something a real
 * paste produces.
 */

describe('asUrl', () => {
  it('accepts a bare http(s) url', () => {
    expect(asUrl('https://example.com/a')?.hostname).toBe('example.com');
    expect(asUrl('  http://example.com  ')?.protocol).toBe('http:');
  });

  it('rejects prose that merely contains a url', () => {
    // A sentence with a link in it is a note, not a link card.
    expect(asUrl('look at https://example.com it is good')).toBeNull();
  });

  it('rejects a non-http protocol', () => {
    expect(asUrl('javascript:alert(1)')).toBeNull();
    expect(asUrl('file:///C:/secrets.txt')).toBeNull();
  });

  it('rejects something that is not a url at all', () => {
    expect(asUrl('just a thought')).toBeNull();
  });
});

describe('detectFromText', () => {
  it('turns a YouTube url into a video card', () => {
    const card = detectFromText('https://www.youtube.com/watch?v=LCEmiRjPEtQ');
    expect(card.type).toBe('video');
    expect(card.data.provider).toBe('YouTube');
  });

  it('turns a youtu.be short url into a video card', () => {
    expect(detectFromText('https://youtu.be/LCEmiRjPEtQ').type).toBe('video');
  });

  it('turns a Vimeo url into a video card', () => {
    const card = detectFromText('https://vimeo.com/76979871');
    expect(card.type).toBe('video');
    expect(card.data.provider).toBe('Vimeo');
  });

  it('turns a direct media file into a video card', () => {
    expect(detectFromText('https://cdn.example.com/clip.mp4').type).toBe('video');
  });

  it('turns an image url into an image card', () => {
    const card = detectFromText('https://example.com/shots/dashboard-v2.png');
    expect(card.type).toBe('image');
    expect(card.data.url).toBe('https://example.com/shots/dashboard-v2.png');
  });

  it('turns any other url into a link card with a derived title and domain', () => {
    const card = detectFromText('https://www.anthropic.com/engineering/building-effective-agents');
    expect(card.type).toBe('link');
    expect(card.data.title).toBe('Building Effective Agents');
    expect(card.data.domain).toBe('anthropic.com');
    // The site's own origin, never a third-party favicon service.
    expect(card.data.favicon).toBe('https://www.anthropic.com/favicon.ico');
  });

  it('turns anything else into a markdown note', () => {
    const card = detectFromText('  ## Idea\n\nwhat if the board *was* the inbox  ');
    expect(card.type).toBe('note');
    expect(card.data.markdown).toBe('## Idea\n\nwhat if the board *was* the inbox');
  });

  it('refuses an empty paste rather than creating a blank card', () => {
    expect(() => detectFromText('   \n ')).toThrow(/nothing to detect/);
  });
});

describe('titleFromUrl', () => {
  it('reads the last path segment as words', () => {
    expect(titleFromUrl(new URL('https://x.com/a/the_model-that+forgot'))).toBe('The Model That Forgot');
  });

  it('falls back to the hostname when the path carries nothing', () => {
    expect(titleFromUrl(new URL('https://www.example.com/'))).toBe('example.com');
  });
});

describe('imageDraftFromDataUrl', () => {
  it('accepts a real image data url', () => {
    const draft = imageDraftFromDataUrl('data:image/png;base64,AAAA', 'shot.png');
    expect(draft.type).toBe('image');
    expect(draft.data.alt).toBe('shot.png');
  });

  it('refuses anything that is not one', () => {
    expect(() => imageDraftFromDataUrl('https://example.com/a.png', 'a.png')).toThrow(/data:image/);
  });
});
