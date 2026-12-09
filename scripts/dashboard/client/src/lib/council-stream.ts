// Pure fold of a council's SSE event stream into a live view-state. No React here
// so the streaming/dedup/status logic is unit-tested directly (council-stream.test.ts).
import type { CouncilStreamEvent, CouncilLiveState } from './types/council';

export function initialLiveState(): CouncilLiveState {
  return {
    messages: [],
    streaming: {},
    speakingId: null,
    currentRound: 0,
    status: 'idle',
    converged: false,
    concludedBy: null,
    verdict: null,
    verdictError: null,
    done: false,
  };
}

/** Reduce one stream event into the live state (immutable). */
export function reduceCouncil(state: CouncilLiveState, ev: CouncilStreamEvent): CouncilLiveState {
  switch (ev.type) {
    case 'replay': {
      const seen = new Set<string>();
      const messages = ev.data.messages.filter(m => (seen.has(m.id) ? false : (seen.add(m.id), true)));
      return { ...state, messages, status: ev.data.running ? 'deliberating' : state.status };
    }
    case 'council_start':
      return { ...state, status: 'deliberating', currentRound: 0 };
    case 'round_start':
      return { ...state, currentRound: ev.data.round };
    case 'speaker_start':
      return { ...state, speakingId: ev.data.speaker, streaming: { ...state.streaming, [ev.data.speaker]: '' } };
    case 'token':
      return {
        ...state,
        streaming: { ...state.streaming, [ev.data.speaker]: (state.streaming[ev.data.speaker] || '') + ev.data.delta },
      };
    case 'message': {
      const m = ev.data.message;
      const exists = state.messages.some(x => x.id === m.id);
      const streaming = { ...state.streaming };
      delete streaming[m.speaker];
      return {
        ...state,
        messages: exists ? state.messages : [...state.messages, m],
        streaming,
        speakingId: state.speakingId === m.speaker ? null : state.speakingId,
      };
    }
    case 'round_end':
      return state;
    case 'converged':
      return { ...state, converged: true, status: 'consensus' };
    case 'concluded':
      return { ...state, concludedBy: ev.data.label };
    case 'speaker_error': {
      const streaming = { ...state.streaming };
      delete streaming[ev.data.speaker];
      return { ...state, streaming, speakingId: state.speakingId === ev.data.speaker ? null : state.speakingId };
    }
    case 'verdict':
      return { ...state, verdict: ev.data.verdict };
    case 'verdict_error':
      return { ...state, verdictError: ev.data.error };
    case 'council_end': {
      const status = ev.data.status === 'failed' ? 'failed' : state.converged ? 'consensus' : 'complete';
      return { ...state, status, speakingId: null };
    }
    case 'stream_end':
      return { ...state, done: true };
    default:
      return state;
  }
}
