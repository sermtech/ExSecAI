// ATDD (RED): iframe srcdoc + sandbox policy. This encodes the security
// contract: trusted -> no sandbox attr + runtime preamble injected; untrusted
// -> sandbox="allow-scripts" + NO preamble. Target: ./widgetSrcdoc.ts +
// ./widgetRuntimePreamble.ts (do not exist yet).
import { describe, it, expect } from 'vitest';
import { sandboxAttr, buildWidgetSrcdoc, iframeProps, PREAMBLE_MARKER, type WidgetLike } from './widgetSrcdoc';

const trusted = { id: 'w-1', kind: 'html', trust: 'trusted', html: '<h1>hi</h1>', css: 'h1{color:red}', js: 'window.ok=1' } as WidgetLike;
const untrusted = { ...trusted, id: 'w-2', trust: 'untrusted' } as WidgetLike;
const urlWidget = { id: 'w-3', kind: 'url', trust: 'untrusted', url: 'https://example.com' } as WidgetLike;

describe('sandboxAttr', () => {
  it('is undefined for trusted (full power)', () => {
    expect(sandboxAttr('trusted')).toBeUndefined();
  });
  it('is allow-scripts for untrusted, with no allow-same-origin', () => {
    expect(sandboxAttr('untrusted')).toBe('allow-scripts');
  });
});

describe('buildWidgetSrcdoc', () => {
  it('composes css, html, and js into one document', () => {
    const doc = buildWidgetSrcdoc(trusted);
    expect(doc).toContain('color:red');
    expect(doc).toContain('<h1>hi</h1>');
    expect(doc).toContain('window.ok=1');
  });
  it('injects the runtime preamble for trusted widgets', () => {
    expect(buildWidgetSrcdoc(trusted)).toContain(PREAMBLE_MARKER);
  });
  it('does NOT inject the runtime preamble for untrusted widgets', () => {
    expect(buildWidgetSrcdoc(untrusted)).not.toContain(PREAMBLE_MARKER);
  });
});

describe('iframeProps', () => {
  it('trusted html -> srcDoc with preamble, no sandbox', () => {
    const p = iframeProps(trusted);
    expect(p.sandbox).toBeUndefined();
    expect(p.srcDoc).toContain(PREAMBLE_MARKER);
    expect(p.src).toBeUndefined();
  });
  it('untrusted html -> srcDoc without preamble, sandbox allow-scripts', () => {
    const p = iframeProps(untrusted);
    expect(p.sandbox).toBe('allow-scripts');
    expect(p.srcDoc).not.toContain(PREAMBLE_MARKER);
  });
  it('url widget -> src, no srcDoc', () => {
    const p = iframeProps(urlWidget);
    expect(p.src).toBe('https://example.com');
    expect(p.srcDoc).toBeUndefined();
  });
});
