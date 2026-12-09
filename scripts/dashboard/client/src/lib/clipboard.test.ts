// @vitest-environment jsdom
/**
 * The clipboard's three outcomes.
 *
 * The reason this has a suite at all: jsdom has no clipboard, and neither does
 * the plain-http LAN origin this app answers on. A boolean return would make
 * those two indistinguishable from a refusal, and only one of the three has
 * advice worth giving. The real-browser half is the phase 5 smoke, which grants
 * and withholds the permission for real; this pins the ladder underneath it.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  writeClipboardText, writeSystemClipboardText, clipboardAvailable,
  CLIPBOARD_OUTCOME_TEXT,
} from './clipboard';
import { systemPasteText } from './api/voice';

// The server route is the ONLY thing the system path talks to, and driving it
// for real would put text on the clipboard of whatever machine runs the suite
// -- and, in 'paste' mode, press Ctrl+V into whatever window happened to have
// focus. The server half of this feature has its own suite
// (test/voice-system-paste.test.js) with the executor injected for the same
// reason.
vi.mock('./api/voice', () => ({ systemPasteText: vi.fn() }));

/** Install a clipboard (or remove one) for the duration of a test. */
function setClipboard(writeText: ((t: string) => Promise<void>) | null) {
  Object.defineProperty(navigator, 'clipboard', {
    value: writeText ? { writeText } : undefined,
    configurable: true,
  });
}

function setSecure(secure: boolean) {
  Object.defineProperty(window, 'isSecureContext', { value: secure, configurable: true });
}

afterEach(() => {
  setClipboard(null);
  setSecure(true);
  // The module mock is created once for the file, so its call log carries over
  // between tests -- and "did this even make the request" is an assertion two of
  // the system-path tests turn on.
  vi.clearAllMocks();
});

describe('clipboardAvailable', () => {
  it('is false on an insecure origin even when the object exists', () => {
    // The LAN http address is the case this whole three-outcome shape exists
    // for: browsers hide the API there, so the app must name the https address
    // rather than report a failure the user cannot act on.
    setClipboard(async () => {});
    setSecure(false);
    expect(clipboardAvailable()).toBe(false);
  });

  it('is false when the API is simply not there', () => {
    setClipboard(null);
    setSecure(true);
    expect(clipboardAvailable()).toBe(false);
  });

  it('is true on a secure origin with a real writeText', () => {
    setClipboard(async () => {});
    setSecure(true);
    expect(clipboardAvailable()).toBe(true);
  });
});

describe('writeClipboardText', () => {
  it('writes and reports ok', async () => {
    const writeText = vi.fn(async () => {});
    setClipboard(writeText);
    expect(await writeClipboardText('buy milk')).toBe('ok');
    expect(writeText).toHaveBeenCalledWith('buy milk');
  });

  it('reports ABSENT, not refused, when the API is missing', async () => {
    setClipboard(null);
    expect(await writeClipboardText('buy milk')).toBe('absent');
  });

  it('reports REFUSED when the browser rejects the write', async () => {
    // What an unfocused tab does -- and a room microphone means the tab is
    // very often unfocused, so this is the common path, not the corner.
    setClipboard(async () => { throw new DOMException('denied', 'NotAllowedError'); });
    expect(await writeClipboardText('buy milk')).toBe('refused');
  });

  it('NEVER throws, whatever the API does', async () => {
    setClipboard(() => { throw new Error('synchronous explosion'); });
    await expect(writeClipboardText('buy milk')).resolves.toBe('refused');
  });

  it('refuses an empty string instead of silently clearing the clipboard', async () => {
    const writeText = vi.fn(async () => {});
    setClipboard(writeText);
    expect(await writeClipboardText('')).toBe('refused');
    expect(writeText).not.toHaveBeenCalled();
  });
});

describe('writeSystemClipboardText', () => {
  // The SERVER's clipboard, not the browser's. It exists because the browser
  // refuses a write from a backgrounded tab, which is exactly the state the
  // owner dictates in -- so none of the three browser outcomes describes what
  // can go wrong here, and reporting one of them would be a lie.
  it('reports ok when the server took the text', async () => {
    vi.mocked(systemPasteText).mockResolvedValue({
      ok: true, mode: 'clipboard', pasted: false, text: 'buy milk',
    });
    expect(await writeSystemClipboardText('buy milk')).toBe('ok');
    expect(systemPasteText).toHaveBeenCalledWith('buy milk');
  });

  it('reports FAILED, not refused, when the server says no', async () => {
    // A 409 (the mode gate is off), a 500 (PowerShell blew up) and a dead
    // dashboard all arrive here as a rejected promise, and all three mean the
    // same thing to the person: the text is not on the system clipboard. What
    // they are NOT is a browser refusal -- nothing about the tab's focus is
    // involved, so 'refused' would send the owner to look at the wrong thing.
    vi.mocked(systemPasteText).mockRejectedValue(new Error('409: {"error":"System paste is off."}'));
    expect(await writeSystemClipboardText('buy milk')).toBe('failed');
  });

  it('NEVER throws, whatever the request does', async () => {
    vi.mocked(systemPasteText).mockImplementation(() => { throw new Error('synchronous explosion'); });
    await expect(writeSystemClipboardText('buy milk')).resolves.toBe('failed');
  });

  it('refuses an empty string without making the request at all', async () => {
    // Same theft the browser path refuses: an empty write CLEARS the owner's
    // system clipboard, and they would blame the last thing they copied. The
    // server refuses it too -- this just does not spend a round trip finding out.
    vi.mocked(systemPasteText).mockResolvedValue({
      ok: true, mode: 'clipboard', pasted: false, text: '',
    });
    expect(await writeSystemClipboardText('')).toBe('refused');
    expect(systemPasteText).not.toHaveBeenCalled();
  });
});

describe('what the user is told', () => {
  it('distinguishes the two failures in words, and says the text is not lost', () => {
    // The composer insert happens BEFORE the clipboard write, so neither
    // failure costs the user their dictation -- and the copy has to say so, or
    // a toast reading "refused" sounds like the whole turn was dropped.
    expect(CLIPBOARD_OUTCOME_TEXT.absent).toMatch(/https/i);
    expect(CLIPBOARD_OUTCOME_TEXT.refused).toMatch(/background/i);
    expect(CLIPBOARD_OUTCOME_TEXT.refused).toMatch(/composer/i);
    expect(CLIPBOARD_OUTCOME_TEXT.absent).toMatch(/composer/i);
    expect(CLIPBOARD_OUTCOME_TEXT.ok).toBe('');
  });

  it('names the SERVER for a server failure, and never blames the tab', () => {
    // Reusing 'refused' here was the tempting shortcut and it would have been a
    // lie: its text says browsers block the write while the tab is in the
    // background, which has nothing to do with a PowerShell error or a 409 from
    // the mode gate. This repo treats misleading prose as a hazard, so the
    // fourth outcome carries its own words -- and they have to point somewhere
    // the owner can actually look.
    expect(CLIPBOARD_OUTCOME_TEXT.failed).toMatch(/server|dashboard/i);
    expect(CLIPBOARD_OUTCOME_TEXT.failed).not.toMatch(/background/i);
    expect(CLIPBOARD_OUTCOME_TEXT.failed).toMatch(/composer/i);
  });
});
