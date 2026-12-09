import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  OPEN_LIVE_ASSIST_EVENT, liveAssistUrl, type OpenLiveAssistDetail,
} from '../lib/capability-client-actions';

/**
 * App-level half of a chat card's "Open live assist"
 * (docs/plans/2026-09-28-chat-capabilities.md 6.7): navigates to
 * `/live-assist?agent=<agent>&card=<cardId>`, where the page preselects the
 * agent and reports its session id back to the card. Mounted once in Layout.
 * Starting the session (and any screen share) stays the user's own tap there.
 */
export function useOpenLiveAssistRequests(): void {
  const navigate = useNavigate();
  useEffect(() => {
    const onRequest = (e: Event) => {
      const detail = (e as CustomEvent<OpenLiveAssistDetail>).detail;
      detail.handled = true;
      navigate(liveAssistUrl(detail.agent, detail.cardId));
    };
    window.addEventListener(OPEN_LIVE_ASSIST_EVENT, onRequest);
    return () => window.removeEventListener(OPEN_LIVE_ASSIST_EVENT, onRequest);
  }, [navigate]);
}
