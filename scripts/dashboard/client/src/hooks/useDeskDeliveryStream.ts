/**
 * Put a desk transcript into the dashboard composer of exactly ONE open tab.
 *
 * Desk dictation (Numpad * or the headset button, docs/plans/2026-10-21-headset-button.md)
 * may be set to output `composer` or `composer_send`. The server then holds the
 * text as a delivery and pushes `{pending}` on the `desk-delivery` topic to
 * EVERY connected page. Each tab waits by how likely it is to be the one the
 * owner is looking at (focused and visible 0 ms, visible 250 ms, hidden
 * 1000 ms), then CLAIMS; the server answers the first claim and refuses the
 * rest, so the text lands once. The winner inserts into the chat displayed in
 * THAT tab and reports the outcome; a delivery nobody claims within 4 s goes to
 * the Windows clipboard server-side, so text is never lost silently.
 *
 * Mounted ONCE, in Layout, under StreamHubProvider (it throws otherwise). The
 * hub replays the last snapshot on reconnect, so an id is handled at most once
 * per tab.
 */
import { useEffect, useRef } from 'react';
import { useSSESnapshot } from './useSSESnapshot';
import { STREAM_TOPICS } from '../lib/stream-topics';
import {
  claimDeskDelivery, settleDeskDelivery,
  type DeskDelivery, type DeskDeliverySnapshot,
} from '../lib/api/voice';

export interface DeskDeliveryDeps {
  /** ChatViewContext.seedDisplayedComposer: false means the words were not taken. */
  seedComposer: (text: string) => boolean;
  /** useChatSocket#sendPrompt: false means no chat is on screen to send to. */
  sendToChat: (text: string) => boolean;
  openPanel: () => void;
}

/** One id per tab, for the life of the tab. Not crypto.randomUUID: that is
 *  undefined outside a secure context, and this app answers on plain http. */
const TAB_ID = (() => {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `tab-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
})();

function claimDelayMs(): number {
  if (document.visibilityState !== 'visible') return 1000;
  return document.hasFocus() ? 0 : 250;
}

/** What the winning tab does with the text; returns the settle it reports. */
function deliver(d: DeskDelivery, deps: DeskDeliveryDeps): [outcome: 'sent' | 'seeded' | 'failed', detail?: string] {
  if (d.output === 'composer_send' && deps.sendToChat(d.text)) return ['sent'];
  if (!deps.seedComposer(d.text)) return ['failed', 'the composer did not take the text'];
  deps.openPanel();
  return d.output === 'composer_send'
    ? ['seeded', 'no chat on screen to send to; inserted into the composer instead']
    : ['seeded'];
}

export function useDeskDeliveryStream(deps: DeskDeliveryDeps): void {
  const { data } = useSSESnapshot<DeskDeliverySnapshot>(STREAM_TOPICS.deskDelivery);
  const depsRef = useRef(deps);
  useEffect(() => { depsRef.current = deps; });
  const seenRef = useRef(new Set<string>());
  const timersRef = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(() => {
    for (const pending of data?.pending ?? []) {
      if (seenRef.current.has(pending.id)) continue;
      seenRef.current.add(pending.id);
      const timer = setTimeout(() => {
        timersRef.current.delete(timer);
        void claimAndDeliver(pending.id);
      }, claimDelayMs());
      timersRef.current.add(timer);
    }

    async function claimAndDeliver(id: string) {
      let won: DeskDelivery | null;
      try {
        won = await claimDeskDelivery(id, {
          tab: TAB_ID, visibility: document.visibilityState, focused: document.hasFocus(),
        });
      } catch (err) {
        console.error('[desk-delivery] claim failed', id, err);
        return;
      }
      if (!won) return; // another tab took it, or it already went to the clipboard
      let outcome: ReturnType<typeof deliver>;
      try {
        outcome = deliver(won, depsRef.current);
      } catch (err) {
        console.error('[desk-delivery] delivery failed', id, err);
        outcome = ['failed', (err as Error).message || String(err)];
      }
      try {
        if (outcome[1] === undefined) await settleDeskDelivery(id, outcome[0]);
        else await settleDeskDelivery(id, outcome[0], outcome[1]);
      } catch (err) {
        console.error('[desk-delivery] settle failed', id, err);
      }
    }
  }, [data]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    };
  }, []);
}
