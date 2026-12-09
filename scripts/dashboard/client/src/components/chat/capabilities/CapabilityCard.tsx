import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { TOUCH_HIT } from '../touch';
import { useCapabilityCard, useCardDecision, useCardStarted } from '../../../hooks/useCapabilityCards';
import {
  requestOpenLiveAssist, requestStartRecording,
} from '../../../lib/capability-client-actions';
import type { CardRef } from '../../../lib/agent-activity-types';
import type { CardRecord, CardState } from '../../../lib/types';
import JobCard from './JobCard';

// Calm redesign: a hairline card on the raised surface, like the hand-off card
// (JobCard). Confirm is the card's one filled control -- it is the costly action.
const SHELL = 'mt-3 rounded-lg border border-line-strong bg-surface-2 px-3.5 py-3 text-body';
const PRIMARY = `${TOUCH_HIT} px-3 py-1 rounded-md text-cap font-medium bg-fg text-bg hover:opacity-90 disabled:opacity-50`;
const SECONDARY = `${TOUCH_HIT} px-3 py-1 rounded-md text-cap border border-line text-fg-2 hover:bg-surface hover:text-fg disabled:opacity-50`;

const FINAL_REASON: Partial<Record<CardState, string>> = {
  canceled: 'Canceled',
  expired: 'Expired before it was confirmed',
  failed: 'Failed',
};

function FinalLine({ record }: { record: CardRecord }) {
  return (
    <div className={`${SHELL} text-fg-muted`} data-testid="capability-card-final">
      <span className="font-medium">{record.title}</span>
      {' -- '}
      {record.error ?? FINAL_REASON[record.state]}
    </div>
  );
}

/** confirm + pending: nothing has run. Confirm runs it and the card becomes the job card. */
function ConfirmBody({ record }: { record: CardRecord }) {
  const { confirm, cancel } = useCardDecision(record.id);
  const busy = confirm.isPending || cancel.isPending;
  const error = confirm.error ?? cancel.error;
  return (
    <div className={SHELL} data-testid="capability-card-confirm">
      <div className="font-medium text-fg">{record.title}</div>
      {record.describe && <div className="mt-0.5 text-cap text-fg-2">{record.describe}</div>}
      <div className="mt-2.5 flex gap-1.5">
        <button type="button" className={PRIMARY} disabled={busy} onClick={() => confirm.mutate()}>
          {confirm.isPending ? 'Starting...' : 'Confirm'}
        </button>
        <button type="button" className={SECONDARY} disabled={busy} onClick={() => cancel.mutate()}>
          Cancel
        </button>
      </div>
      {error && <div className="mt-1 text-cap text-err">{error.message}</div>}
    </div>
  );
}

/**
 * client_action + pending: one tap asks the app shell (window event) to start the
 * recorder or open live assist. The recorder answers with its capture id, which
 * is reported here; live assist reports its own session id from its page.
 */
function ClientActionBody({ record }: { record: CardRecord }) {
  const started = useCardStarted();
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // WHICH client action is the server's to say (the card record carries it); the
  // client keeps no capability -> action map of its own. No agent is fine for live
  // assist: the page then lets the user pick one.
  const action = record.clientAction;
  const agent = typeof record.params.agent === 'string' ? record.params.agent : '';

  if (!action) {
    return (
      <div className={`${SHELL} text-err`}>
        {record.title} -- the card does not say which client action to perform
      </div>
    );
  }

  const run = async () => {
    setError(null);
    setBusy(true);
    try {
      if (action.type === 'start_recording') {
        const captureId = await requestStartRecording();
        await started.mutateAsync({ cardId: record.id, jobId: captureId });
      } else {
        requestOpenLiveAssist(agent, record.id);
        setOpened(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={SHELL} data-testid="capability-card-client-action">
      <div className="font-medium text-fg">{record.title}</div>
      {record.describe && <div className="mt-0.5 text-cap text-fg-2">{record.describe}</div>}
      <div className="mt-2.5">
        <button type="button" className={PRIMARY} disabled={busy} onClick={() => { void run(); }}>
          {busy ? 'Starting...' : action.label}
        </button>
      </div>
      {opened && (
        <div className="mt-1 text-cap text-fg-muted">
          Live assist is open with {agent}. Start the session there; this card follows it once it starts.
        </div>
      )}
      {error && <div className="mt-1 text-cap text-err">{error}</div>}
    </div>
  );
}

/**
 * A chat capability card (docs/plans/2026-09-28-chat-capabilities.md 6.7). The
 * reply saved it as a `CardRef` -- ids and a title only -- so its state is read
 * from `GET /api/capabilities/cards/:id` on every render, and it draws whatever
 * that record says: a pending confirm, a pending client action, a final line,
 * or the live job.
 */
export default function CapabilityCard({ card }: { card: CardRef }) {
  const { data: record, error, isPending } = useCapabilityCard(card.id);

  if (isPending) {
    return (
      <div className={`${SHELL} flex items-center gap-1.5 text-fg-muted`} data-testid="capability-card-loading">
        <Loader2 className="w-3 h-3 animate-spin" /> {card.title}
      </div>
    );
  }
  if (error || !record) {
    return (
      <div className={`${SHELL} text-err`} data-testid="capability-card-error">
        {card.title} -- card unavailable: {error ? error.message : 'no record'}
      </div>
    );
  }

  if (record.kind === 'job' && record.jobId) {
    return <JobCard capability={record.capability} jobId={record.jobId} title={record.title} />;
  }
  if (record.state === 'canceled' || record.state === 'expired' || record.state === 'failed') {
    return <FinalLine record={record} />;
  }
  if (record.kind === 'confirm' && record.state === 'pending') return <ConfirmBody record={record} />;
  if (record.kind === 'client_action' && record.state === 'pending') return <ClientActionBody record={record} />;

  // Outside the contract (6.3): say so rather than guess what it means.
  return (
    <div className={`${SHELL} text-err`} data-testid="capability-card-error">
      {record.title} -- card is {record.kind}/{record.state}{record.kind === 'job' ? ' with no job id' : ''}
    </div>
  );
}
