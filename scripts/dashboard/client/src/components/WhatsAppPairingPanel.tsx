/**
 * Settings > WhatsApp > Link device.
 *
 * WHY THIS EXISTS: the channel could not be paired at all. It passed Baileys'
 * `printQRInTerminal`, which v7 reduced to a deprecation warning that prints
 * nothing, so the only documented way in ("scan the QR in the server terminal")
 * showed an empty terminal. Linking is also the step most likely to fail for
 * reasons no code change can fix -- some accounts now require a WebAuthn passkey
 * during device linking, which a headless client cannot produce -- so it needs to
 * be testable in one click BEFORE committing to run the channel.
 *
 * THE COPY IS THE SERVER'S. `view.headline`/`view.detail` come from
 * `describePairing`, which is unit-tested to raise the passkey gate as something
 * to check and never as something we detected -- we cannot tell a gated account
 * from a phone nobody picked up. Do not reword either string here, or that
 * guarantee stops being enforced by anything.
 *
 * Polling runs ONLY while a QR is live, not while the Settings page is open: the
 * app already spends its six-connections-per-origin budget carefully.
 */
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { QrCode, Loader2, X } from 'lucide-react';
import { fetchWhatsAppPairing, startWhatsAppPairing, cancelWhatsAppPairing } from '../lib/api';
import type { WhatsAppPairingResponse, WhatsAppPairingView } from '../lib/types';
import { Button } from './ui/Button';
import { Icon } from './ui/Icon';

const TONE_CLASS: Record<WhatsAppPairingView['tone'], string> = {
  neutral: 'text-fg-2',
  success: 'text-ok',
  warning: 'text-warn',
  error: 'text-err',
};

/** Statuses where the state can still change on its own, so polling earns its keep. */
const LIVE_STATUSES = new Set(['connecting', 'awaiting_scan']);

export default function WhatsAppPairingPanel() {
  const qc = useQueryClient();
  const [opened, setOpened] = useState(false);

  const { data, isFetching, error: pollError } = useQuery<WhatsAppPairingResponse>({
    queryKey: ['whatsapp-pairing'],
    queryFn: fetchWhatsAppPairing,
    enabled: opened,
    refetchInterval: (query) =>
      LIVE_STATUSES.has(query.state.data?.state.status ?? '') ? 2000 : false,
  });

  const start = useMutation({
    mutationFn: startWhatsAppPairing,
    onSuccess: (res) => qc.setQueryData(['whatsapp-pairing'], res),
  });
  const cancel = useMutation({
    mutationFn: cancelWhatsAppPairing,
    onSuccess: (res) => qc.setQueryData(['whatsapp-pairing'], res),
  });

  const state = data?.state;
  const view = data?.view;
  const live = LIVE_STATUSES.has(state?.status ?? '');
  // A paired socket stays open even with the channel disabled -- it is a real
  // linked device on the account -- so it must be closable from here too.
  const closable = live || state?.status === 'paired';
  const failure = (start.error ?? pollError) as Error | undefined;

  function handleStart() {
    setOpened(true);
    start.mutate();
  }

  return (
    <div className="space-y-2 pt-2 border-t border-line">
      <div className="flex items-center gap-2">
        <QrCode aria-hidden="true" className="w-4 h-4 text-fg-2" />
        <h3 className="text-body font-medium text-fg-2">Link device</h3>
      </div>
      <p className="text-xs text-fg-muted">
        Pairing connects this server to WhatsApp as a linked device, the same way WhatsApp Web does.
        You can do this while the channel is disabled -- nothing reads or answers messages until you
        enable it above.
      </p>

      <div className="flex gap-2">
        {/* The spinner is drawn by hand rather than with Button's `loading`,
            which would also DISABLE the button during the first fetch. */}
        <Button onClick={handleStart} disabled={start.isPending || live}>
          {start.isPending || (isFetching && !data)
            ? <Icon icon={Loader2} className="animate-spin" />
            : <Icon icon={QrCode} />}
          {live ? 'Pairing...' : 'Link device'}
        </Button>
        {closable && (
          <Button icon={X} onClick={() => cancel.mutate()} disabled={cancel.isPending}>
            {live ? 'Stop' : 'Disconnect'}
          </Button>
        )}
      </div>

      {failure && (
        <div className="text-xs text-err">{failure.message}</div>
      )}

      {view && (
        <div className="space-y-2">
          <div className={`text-body font-medium ${TONE_CLASS[view.tone]}`}>{view.headline}</div>
          <div className="text-xs text-fg-muted">{view.detail}</div>
          {data?.qrDataUrl && (
            // A white plate regardless of theme: a QR inverted by a dark palette
            // does not scan, and every theme here but one is dark.
            <div className="inline-block rounded-lg bg-white p-3">
              <img src={data.qrDataUrl} alt="WhatsApp pairing QR code" width={240} height={240} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
