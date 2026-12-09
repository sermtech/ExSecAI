// Security contract for widget iframes: trusted widgets get the runtime
// preamble (window.exsecai bridge) and no sandbox attribute (full power,
// same-origin); untrusted widgets get sandbox="allow-scripts" (no
// allow-same-origin) and never receive the preamble. Kept simple and
// explicit -- do not merge these two code paths.

import { RUNTIME_PREAMBLE, PREAMBLE_MARKER, EXSECAI_TAG } from './widgetRuntimePreamble';

export { PREAMBLE_MARKER, EXSECAI_TAG };

export type WidgetTrust = 'trusted' | 'untrusted';
export type WidgetKind = 'html' | 'url';

export interface WidgetLike {
  id: string;
  kind: WidgetKind;
  trust?: WidgetTrust;
  html?: string;
  css?: string;
  js?: string;
  url?: string;
}

export interface IframeProps {
  src?: string;
  srcDoc?: string;
  sandbox?: string;
}

export function sandboxAttr(trust: WidgetTrust | undefined): string | undefined {
  return trust === 'untrusted' ? 'allow-scripts' : undefined;
}

export function buildWidgetSrcdoc(widget: WidgetLike): string {
  const css = widget.css ?? '';
  const html = widget.html ?? '';
  const js = widget.js ?? '';
  const preamble = widget.trust === 'trusted' ? RUNTIME_PREAMBLE : '';

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
${css}
</style>
</head>
<body>
${html}
${preamble}
<script>
${js}
</script>
</body>
</html>`;
}

export function iframeProps(widget: WidgetLike): IframeProps {
  if (widget.kind === 'url') {
    return { src: widget.url };
  }
  return {
    srcDoc: buildWidgetSrcdoc(widget),
    sandbox: sandboxAttr(widget.trust),
  };
}
