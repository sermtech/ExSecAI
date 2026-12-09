import { useEffect, useReducer, useState } from 'react';
import { councilEventsUrl } from '../lib/api/councils';
import { initialLiveState, reduceCouncil } from '../lib/council-stream';
import type { CouncilStreamEvent, CouncilLiveState } from '../lib/types/council';

type StreamAction = CouncilStreamEvent | { type: '__reset' };

function streamReducer(state: CouncilLiveState, action: StreamAction): CouncilLiveState {
  if (action.type === '__reset') return initialLiveState();
  return reduceCouncil(state, action as CouncilStreamEvent);
}

/**
 * Subscribe to a council's live SSE event stream and fold it into a live view
 * state (messages + per-speaker streaming text + status + verdict). Only opens a
 * connection when `enabled` (i.e. the council is running). The server replays the
 * finalized transcript on connect and closes the stream with a stream_end event.
 */
export function useCouncilStream(councilId: string | null, enabled: boolean) {
  const [live, dispatch] = useReducer(streamReducer, undefined, initialLiveState);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    // Disabled: nothing to open. `connected` is already false -- the initial
    // state, or the previous run's cleanup below set it.
    if (!councilId || !enabled) return;
    dispatch({ type: '__reset' });
    const es = new EventSource(councilEventsUrl(councilId));
    es.onopen = () => setConnected(true);
    es.onmessage = (e) => {
      let parsed: CouncilStreamEvent | null = null;
      try { parsed = JSON.parse(e.data); } catch { return; }
      if (!parsed || !parsed.type) return;
      dispatch(parsed);
      if (parsed.type === 'stream_end') { es.close(); setConnected(false); }
    };
    es.onerror = () => setConnected(false);
    return () => { es.close(); setConnected(false); };
  }, [councilId, enabled]);

  return { live, connected };
}
