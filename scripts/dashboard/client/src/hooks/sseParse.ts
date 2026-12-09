// Pure SSE line-parsing helper shared by any fetch()-based (not EventSource,
// which is GET-only) SSE consumer -- e.g. the Learn generate stream, which is
// a POST. Consumes complete `\n\n`-delimited records out of `buffer` and
// returns the leftover partial record so the caller can keep buffering.
export interface ParsedSseEvent {
  event: string;
  data: string;
}

export function parseSseEvents(buffer: string): { events: ParsedSseEvent[]; rest: string } {
  const events: ParsedSseEvent[] = [];
  let rest = buffer;
  let sep;
  while ((sep = rest.indexOf('\n\n')) !== -1) {
    const record = rest.slice(0, sep);
    rest = rest.slice(sep + 2);
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of record.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length === 0) continue;
    events.push({ event, data: dataLines.join('\n') });
  }
  return { events, rest };
}
