import { useEffect, useRef } from 'react';
import { iframeProps, type WidgetLike } from '../../../lib/sandbox/widgetSrcdoc';
import { createBridge } from '../../../lib/sandbox/runtimeBridge';
import type { WidgetBlock, EmbedBlock, RuntimeRequest, RuntimeResponse } from '../../../lib/types/lesson';

// Inline sandbox renderer for the interactive lesson block kinds (widget/embed).
// Unlike the Space WidgetFrame (a draggable/resizable canvas card), this is a
// plain in-flow iframe sized for the reading column. It reuses the SAME
// security core: iframeProps (sandbox attr + trusted-only runtime preamble) and
// the postMessage bridge. Trust is fail-safe here -- anything not explicitly
// 'trusted' is treated as untrusted (sandboxed, no host bridge); the server
// re-checks trust authoritatively on every runtime call.

const FRAME_HEIGHT = 360;

function toWidgetLike(block: WidgetBlock | EmbedBlock): WidgetLike {
  const trust = block.trust === 'trusted' ? 'trusted' : 'untrusted';
  // A url embed loads the external resource directly (kind 'url'); everything
  // else renders its inline html/css/js sandboxed (kind 'html').
  if (block.kind === 'embed' && block.url) {
    return { id: block.id, kind: 'url', trust, url: block.url };
  }
  return { id: block.id, kind: 'html', trust, html: block.html ?? '', css: block.css, js: block.js };
}

export default function LessonSandboxBlock({ block, runtimeCall }: {
  block: WidgetBlock | EmbedBlock;
  // Bound to (this workspace, this lesson). Omitted in contexts without a live
  // runtime -- trusted widgets then simply have no working host bridge.
  runtimeCall?: (blockId: string, req: RuntimeRequest) => Promise<RuntimeResponse>;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const like = toWidgetLike(block);
  const isTrusted = like.trust === 'trusted';

  // Forward tagged postMessage traffic from this iframe to runtimeCall and post
  // the response back. Trusted widgets only (untrusted never get the bridge).
  useEffect(() => {
    if (!isTrusted || !runtimeCall) return undefined;
    const bridge = createBridge({
      send: (req) => runtimeCall(block.id, { ...req, params: req.params as Record<string, unknown> | undefined }),
    });
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      void bridge.onMessage(event);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [isTrusted, block.id, runtimeCall]);

  const frameProps = iframeProps(like);
  const title = block.title;

  return (
    <div style={{ border: '1px solid var(--border-default)', borderRadius: 'var(--lv-radius)', overflow: 'hidden', background: 'var(--bg-secondary)' }}>
      {(title || !isTrusted) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px', borderBottom: '1px solid var(--border-default)', background: 'var(--bg-tertiary)', fontSize: 12.5, color: 'var(--text-secondary)' }}>
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title || 'Interactive'}</span>
          {!isTrusted && (
            <span className="shrink-0 text-cap text-fg-muted">sandboxed</span>
          )}
        </div>
      )}
      <iframe
        ref={iframeRef}
        {...frameProps}
        style={{ width: '100%', height: FRAME_HEIGHT, border: 0, display: 'block' }}
        allow="fullscreen"
        referrerPolicy="no-referrer"
        loading="lazy"
        title={title || 'Interactive block'}
      />
    </div>
  );
}
