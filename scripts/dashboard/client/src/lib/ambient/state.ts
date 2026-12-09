/**
 * Ambient mode -- deriving the one state the whole surface is keyed on.
 *
 * Pure and framework-free on purpose, like `lib/council-stream.ts`: the
 * ordering below is the entire behaviour of the colour ramp, and it should be
 * testable without mounting a component or opening a socket.
 */
import type { AmbientState } from './palette';

/**
 * Mirrors `hooks/useChatSocket.ts#AgentPhase`. Imported as a structural type
 * rather than re-declared so a new phase there is a compile error here, not a
 * silent fall-through to `thinking`.
 */
export type AgentPhaseLike =
  | 'idle'
  | 'preparing'
  | 'thinking'
  | 'preparing-response'
  | 'tool-running'
  | 'processing-results'
  | 'streaming'
  | 'continuing'
  | 'compacting'
  | 'retrying';

/** Mirrors `lib/voiceSessionMachine.ts#VoiceState`. */
export type VoiceStateLike =
  | 'idle'
  | 'armed'
  | 'speaking'
  | 'cooldown'
  | 'capturing'
  | 'stopping';

export interface AmbientInputs {
  /** The chat socket. A dead socket is a SKIN, and it outlives every phase. */
  connected: boolean;
  /** Any live error the surface owes an explanation for. */
  errorMessage: string | null;
  voiceState: VoiceStateLike;
  agentPhase: AgentPhaseLike;
}

/**
 * First match wins. The order is the design.
 *
 * `error` outranks everything because a dead socket outlives every transition:
 * with the daemon stopped under an armed page, butler's surface read
 * "standing by" for as long as the outage lasted, and the only signals were
 * inside a collapsed drawer.
 *
 * `listening` outranks the agent phases because the microphone being open is
 * the most consequential thing on screen -- the room is being recorded, and
 * that must never be reported as "thinking".
 *
 * There is no `off`: the overlay is mounted only while it is open, so nothing
 * could ever ask for that state. There is no `working` either -- background
 * tasks are not what this surface is about, and a task census repainting it out
 * from under a live conversation was the reason that state ranked last anyway.
 */
export function deriveAmbientState(input: AmbientInputs): AmbientState {
  if (!input.connected || input.errorMessage) return 'error';
  if (input.voiceState === 'capturing' || input.voiceState === 'stopping') {
    return 'listening';
  }
  if (input.agentPhase === 'streaming' || input.agentPhase === 'continuing') {
    return 'answering';
  }
  if (input.agentPhase !== 'idle') return 'thinking';
  // THE MACHINE TALKING OUT LOUD, and it outranks `armed` for the same reason
  // `listening` does: a sound in the room is the biggest fact about this
  // machine, whichever direction it is travelling. Below the agent phases
  // because speech follows `agent_end`, so the two never contend.
  //
  // Until 2026-08-20 there was no state for it at all. The bus has carried
  // `speaking` since wake mode was built -- the wake session enters it while a
  // reply is read aloud -- and nothing here read it, so the surface said
  // "Standing by" while the room could hear the answer.
  if (input.voiceState === 'speaking') return 'speaking';
  // The microphone being OPEN is worth its own state. In wake mode the mic
  // stays live between turns, and a room that is being heard is the biggest
  // fact about this machine.
  if (input.voiceState === 'armed' || input.voiceState === 'cooldown') {
    return 'armed';
  }
  return 'idle';
}

/**
 * Is there a REAL MEASUREMENT to draw for this state?
 *
 * STATE DECIDES, never signal presence. The wake session holds the microphone
 * open across a whole conversation, so "there is a level on the tap" does not
 * mean the room is what the surface is reporting: while the agent thinks or
 * answers, the picture belongs to the agent, and the band draws that state's
 * own declared gesture. Feeding the chain silence outside these states is what
 * keeps `answering` from quietly becoming a picture of the room.
 *
 * It was called `micIsSubject` until 2026-08-20, when it stopped being true:
 * `speaking` measures the TTS output rather than the room. The rule did not
 * change -- state decides, and the state's subject must be what is drawn -- but
 * the microphone is no longer the only thing that can be the subject. The bus
 * ranks the publishers, so whichever of them the state names is the one whose
 * level and frames arrive here.
 */
export function signalIsSubject(state: AmbientState): boolean {
  return state === 'listening' || state === 'armed' || state === 'speaking';
}

/** The words. Every state must be distinguishable in a STILL frame. */
export interface AmbientCopy {
  kicker: string;
  headline: string;
  desc: string;
}

export const AMBIENT_COPY: Record<AmbientState, AmbientCopy> = {
  idle: {
    kicker: 'EXSECAI / IDLE',
    headline: 'Standing by',
    desc: 'The microphone is closed. Say something with the wake word on, or ask in chat.',
  },
  armed: {
    kicker: 'EXSECAI / ARMED',
    headline: 'Armed and quiet',
    desc: 'The microphone is open, waiting for the wake word.',
  },
  listening: {
    kicker: 'EXSECAI / LISTENING',
    headline: 'Listening',
    desc: 'The microphone is open.',
  },
  thinking: {
    kicker: 'EXSECAI / THINKING',
    headline: 'Working',
    desc: 'Reading, planning and running tools.',
  },
  answering: {
    kicker: 'EXSECAI / ANSWERING',
    headline: 'Answering',
    desc: 'The reply is streaming in.',
  },
  speaking: {
    kicker: 'EXSECAI / SPEAKING',
    headline: 'Speaking',
    desc: 'Reading the answer out loud. Say the wake word to cut in.',
  },
  error: {
    kicker: 'EXSECAI / ERROR',
    headline: 'Lost the dashboard',
    desc: 'The connection dropped and has not come back.',
  },
};

/**
 * Markdown flattened to something a GLANCE can read.
 *
 * An agent reply is markdown, and rendering it verbatim put `**Playlists**`
 * and a bare `https://www.youtube.com/playlist?list=...` on screen in four
 * lines of 16px type. butler solved the same problem by rendering a closed set
 * of elements and DELIBERATELY no `a` and no `img` -- every string here came
 * from a microphone in a room or from a coding agent, and a URL must not
 * become something clickable on an always-on surface.
 *
 * This surface takes the same rule further because it is not a transcript: it
 * shows four clamped lines of the current answer while you watch it arrive,
 * and the chat panel underneath is where the real thing is read. So the
 * markup is REMOVED rather than rendered. Nothing here emits HTML.
 */
export function glanceText(md: string | null): string | null {
  if (!md) return null;
  return md
    // fenced blocks first, or their contents leak out as prose
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/`([^`]+)`/g, '$1')
    // images before links, since the syntax nests
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' [image] ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    // a bare URL is unreadable at a glance and must not look clickable
    .replace(/https?:\/\/\S+/g, '[link]')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s{0,3}[-*+]\s+/gm, '')
    .replace(/^\s{0,3}\d+\.\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|\W)_([^_]+)_(?=\W|$)/g, '$1$2')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^\s*[-*_]{3,}\s*$/gm, ' ')
    .replace(/\s+/g, ' ')
    .trim() || null;
}

/**
 * The state's own level floor.
 *
 * An armed surface in a silent room must not look like a closed one -- that is
 * the one difference here that may never be subtle. `thinking` gets a FIXED
 * value rather than a fabricated level, because a made-up number is a drawing
 * of a measurement nobody took.
 */
export function stateLevel(
  state: AmbientState,
  live: number,
  flash: number,
  breath: number,
): number {
  if (state === 'error') return 0;
  if (state === 'thinking') return 0.34 + breath * 0.06;
  // DECLARED, not measured -- and it has to be, because `micIsSubject` denies
  // `answering` the microphone on purpose (see above) and the chain is pumped
  // with silence. It used to share the measured branch with `listening`, so it
  // asked for a reading it could never receive: replaying the overlay's own
  // loop for two seconds of a loud room measured 0.0000, and the lattice sat
  // collapsed under the headline "Answering" for the whole of every reply.
  // Above `thinking`, because the ramp warms towards the answer.
  if (state === 'answering') return 0.46 + breath * 0.14;
  if (state === 'listening') return Math.min(1, live * 1.15 + flash * 0.3);
  // MEASURED WHERE THERE IS A MEASUREMENT, with a floor underneath it. The
  // kokoro backend gives this state a real tap; the browser backend is
  // `speechSynthesis` and exposes NO audio node, so `live` is flatly 0 there
  // however loud the room is. Without the floor, half the backends would get
  // the dead band that `answering` just had.
  if (state === 'speaking') {
    return Math.min(1, Math.max(0.42, live * 1.15 + flash * 0.3));
  }
  // Armed keeps a visible floor of its own, above idle's, so a quiet room
  // still reads as "open" rather than as "off".
  if (state === 'armed') return Math.min(1, 0.18 + live * 0.95);
  // Idle is fed silence too, so the `+ live` term it carried was unreachable:
  // by the time the surface is idle the chain has been pumped with zero for
  // far longer than its 90 ms release. Dropped so the rule holds everywhere --
  // a state the microphone is not the subject of declares its own level.
  return 0.1;
}
