/**
 * Client actions of chat capability cards (docs/plans/2026-09-28-chat-capabilities.md
 * 6.7): the two things a server-side tool cannot do -- start the app-level
 * recorder and open live assist -- are asked of the app shell through window
 * events, because the card lives deep in a chat surface and the recorder and
 * the router's shell live in `components/Layout.tsx`. One definition of each
 * event, used by both ends.
 *
 * Every request FAILS when nothing handled it: the handler sets
 * `detail.handled` synchronously, so a card mounted where no shell listens
 * reports that instead of waiting forever.
 */

export const START_RECORDING_EVENT = 'exsecai:start-recording';
export const OPEN_LIVE_ASSIST_EVENT = 'exsecai:open-live-assist';

export type ClientActionType = 'start_recording' | 'open_live_assist';

export type StartRecordingReply = { captureId: string } | { error: string };

export interface StartRecordingDetail {
  handled: boolean;
  reply: (result: StartRecordingReply) => void;
}

export interface OpenLiveAssistDetail {
  handled: boolean;
  agent: string;
  cardId: string;
}

/** Ask the shell's recorder to start. Resolves with the new capture id. */
export function requestStartRecording(): Promise<string> {
  return new Promise((resolve, reject) => {
    const detail: StartRecordingDetail = {
      handled: false,
      reply: (result) => {
        if ('captureId' in result) resolve(result.captureId);
        else reject(new Error(result.error));
      },
    };
    window.dispatchEvent(new CustomEvent(START_RECORDING_EVENT, { detail }));
    if (!detail.handled) reject(new Error('No recorder is listening in this window'));
  });
}

/** Ask the shell to open live assist for `agent`, tied to `cardId`. */
export function requestOpenLiveAssist(agent: string, cardId: string): void {
  const detail: OpenLiveAssistDetail = { handled: false, agent, cardId };
  window.dispatchEvent(new CustomEvent(OPEN_LIVE_ASSIST_EVENT, { detail }));
  if (!detail.handled) throw new Error('Nothing is listening to open live assist in this window');
}

/** The live-assist deep link a card opens; the page reads both params. */
export const liveAssistUrl = (agent: string, cardId: string) =>
  `/live-assist?${new URLSearchParams({ agent, card: cardId }).toString()}`;
