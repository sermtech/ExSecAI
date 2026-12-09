import compression from 'compression';

/**
 * Response compression for the dashboard.
 *
 * WHY: nothing was compressed at all -- express.static was mounted with no
 * compression middleware, so the 2151 KB entry chunk went out as 2,206,360 raw
 * bytes and the whole first load was 9020 KB. Invisible on loopback; over a
 * throttled link it was most of a 37.9 second first paint.
 *
 * THE ONE THING THAT MUST NOT BREAK: Server-Sent Events. compression() buffers
 * output to make it worth compressing, which for a `text/event-stream` means an
 * event sits in the buffer instead of reaching the browser. That would silently
 * undo the multiplexed stream this app relies on for live updates -- the page
 * would look fine and simply stop updating, which is the worst kind of
 * regression. So SSE is excluded outright rather than compressed-and-flushed:
 * an event stream is a sequence of tiny JSON snapshots where latency matters
 * and total bytes do not.
 *
 * @returns {import('express').RequestHandler}
 */
export function makeCompression() {
  return compression({
    filter(req, res) {
      const type = String(res.getHeader('Content-Type') || '');
      if (type.includes('text/event-stream')) return false;
      // Otherwise defer to compression's own heuristics (content type,
      // Accept-Encoding, the no-transform cache directive).
      return compression.filter(req, res);
    },
  });
}
