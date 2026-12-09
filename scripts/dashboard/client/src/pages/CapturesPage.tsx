import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom'; // TEMPORARY Phase 0 diagnostic
import { Square, Pencil, FileText, Check, X, Activity } from 'lucide-react';
import { useCaptures, useCaptureDevices, useCaptureCommands, useCaptureDigests, useCaptureDigestFile } from '../hooks/useCaptures';
import { useVoiceConfig } from '../hooks/useVoiceConfig';
import { useNow } from '../hooks/useNow';
import { groupCaptures } from '../lib/capture-view';
import CaptureCard from '../components/captures/CaptureCard';
import PageSkeleton from '../components/PageSkeleton';
import MarkdownView from '../components/markdown/MarkdownView';
import { Button } from '../components/ui/Button';
import { IconButton } from '../components/ui/IconButton';
import { Input } from '../components/ui/Field';
import { OverflowMenu } from '../components/ui/OverflowMenu';
// TEMPORARY Phase 0 diagnostic
import CaptureDiagnosticsPanel from '../components/captures/CaptureDiagnosticsPanel';

/** A digest looks back over a day by default -- the span the page offers. */
const RANGES: { label: string; hours: number }[] = [
  { label: 'Today', hours: 24 },
  { label: 'Last 3 days', hours: 72 },
  { label: 'This week', hours: 24 * 7 },
];

/**
 * Renaming a device, in place.
 *
 * It lives here rather than in a settings page because a device NAME is the one
 * thing that decides whether one laptop's four origins are one device or four,
 * and this is the page where a user sees the consequence.
 */
function DeviceRow({ deviceId, name }: { deviceId: string; name: string }) {
  const { rename } = useCaptureCommands();
  const [editing, setEditing] = useState(false);

  if (!editing) {
    return (
      <span className="inline-flex items-center gap-0.5 text-body font-medium text-fg">
        {name}
        <IconButton icon={Pencil} size="sm" label={`Rename ${name}`} onClick={() => setEditing(true)} />
      </span>
    );
  }

  return (
    <form
      className="inline-flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const next = String(new FormData(e.currentTarget).get('name') ?? '').trim();
        // The id is kept, so every capture already recorded under this device
        // stays attached to it.
        if (next && next !== name) rename.mutate({ deviceId, name: next });
        setEditing(false);
      }}
    >
      <Input
        name="name"
        defaultValue={name}
        aria-label={`New name for ${name}`}
        className="w-32"
      />
      <IconButton type="submit" icon={Check} size="sm" label="Save name" />
      <IconButton icon={X} size="sm" label="Cancel rename" onClick={() => setEditing(false)} />
    </form>
  );
}

/**
 * A rendered digest.
 *
 * One component for both of them: a digest just built and a stored one read back
 * are the same document, and the freshly built one additionally knows which
 * captures it could not see -- which is a fact about THAT reading, so a stored
 * file simply has none to name.
 */
function DigestPanel({ text, incomplete = [] }: { text: string; incomplete?: string[] }) {
  return (
    <div className="rounded-lg border border-line bg-surface p-3 mb-4">
      {incomplete.length > 0 && (
        <p className="text-cap text-warn mb-2">
          Notes incomplete for: {incomplete.join('; ')}
        </p>
      )}
      <MarkdownView>{text}</MarkdownView>
    </div>
  );
}

/**
 * Captures -- the inbox.
 *
 * The page answers, in order: is anything recording right now, what was captured
 * and what did it come to, and where is the audio behind it. Organized notes are
 * the headline of every card; the raw transcript and the players are underneath,
 * because they are what you open when you doubt a line rather than what you came
 * to read.
 */
export default function CapturesPage() {
  const { data: rows, isLoading, sseConnected } = useCaptures();
  const { data: devices } = useCaptureDevices();
  const { data: digests } = useCaptureDigests();
  const voice = useVoiceConfig();
  const { stop, digest } = useCaptureCommands();
  // While something records, its card's elapsed time ticks every second like
  // the header's REC chip (LIBB-21: the card read 25s while the chip read 54s);
  // otherwise the coarsest thing that moves here is an expiry countdown.
  const anyLive = (rows ?? []).some(c => c.live);
  const now = useNow(anyLive ? 1000 : 30_000);
  const [openDigest, setOpenDigest] = useState<string | null>(null);
  const [devicesOpen, setDevicesOpen] = useState(false);
  // Which range the digest being built covers, so the right button spins.
  const [digestRange, setDigestRange] = useState<string | null>(null);
  const { data: digestFile } = useCaptureDigestFile(openDigest);
  const [searchParams, setSearchParams] = useSearchParams(); // TEMPORARY Phase 0 diagnostic
  const diagOpen = searchParams.get('diag') === '1'; // TEMPORARY Phase 0 diagnostic

  const retentionDays = voice.capture?.retentionDays ?? 7;
  const groups = useMemo(() => groupCaptures(rows ?? []), [rows]);
  const live = (rows ?? []).filter(c => c.live);
  // What is recording now sits on top; the rest reads as "Earlier", newest first.
  const liveGroups = groups.filter(g => g.live);
  const earlierGroups = groups.filter(g => !g.live);
  const card = (g: (typeof groups)[number], asRow = false) => (
    <CaptureCard key={g.key} group={g} devices={devices} retentionDays={retentionDays} now={now} asRow={asRow} />
  );

  if (isLoading) return <PageSkeleton />;

  return (
    <div className="max-w-4xl mx-auto">
      <div className="flex items-start justify-between gap-3 flex-wrap mb-1">
        <h1 className="text-heading font-semibold tracking-tight text-fg">Captures</h1>
        <div className="flex items-center gap-2">
          {live.length > 0 && (
            <Button
              variant="secondary"
              icon={Square}
              onClick={() => { for (const c of live) stop.mutate(c.id); }}
              disabled={stop.isPending}
            >
              Stop everything <span className="font-mono tabular-nums">({live.length})</span>
            </Button>
          )}
          {/* TEMPORARY Phase 0 diagnostic: reachable from the page, not only
              by typing ?diag=1 (LIBB-22). */}
          <OverflowMenu
            label="Captures"
            actions={[{
              label: diagOpen ? 'Hide diagnostics' : 'Show diagnostics',
              icon: Activity,
              onSelect: () => setSearchParams(prev => {
                const next = new URLSearchParams(prev);
                if (diagOpen) next.delete('diag'); else next.set('diag', '1');
                return next;
              }),
            }]}
          />
        </div>
      </div>

      {/*
        Disclosure, not legal cover. Software cannot obtain the other parties'
        consent, and this is the only honest thing it can offer instead.
      */}
      <div className="text-cap text-fg-muted space-y-0.5 mb-5 max-lg:hidden">
        <p>
          Press the Rec key in the header on any device to start recording.
          Audio expires after <span className="font-mono tabular-nums">{retentionDays}</span> days unless kept; transcripts and notes are kept.
        </p>
        <p>
          Recording calls or rooms may require the consent of everyone present, depending
          on where you are. Captures are stored locally on this machine.
        </p>
      </div>
      {/* Phone: the same disclosure, one line that opens, so the captures come
          first (LIBB-31). The consent sentence stays one tap away, never gone. */}
      <details className="text-cap text-fg-muted mb-3 lg:hidden">
        <summary className="min-h-11 flex items-center cursor-pointer">
          Audio expires after <span className="font-mono tabular-nums mx-1">{retentionDays}</span> days unless kept. Recording and consent
        </summary>
        <div className="space-y-0.5 pb-2">
          <p>Press the Rec key in the header on any device to start recording. Transcripts and notes are kept.</p>
          <p>
            Recording calls or rooms may require the consent of everyone present, depending
            on where you are. Captures are stored locally on this machine.
          </p>
        </div>
      </details>

      {/* TEMPORARY Phase 0 diagnostic */}
      {diagOpen && <CaptureDiagnosticsPanel />}

      {/* Phone: devices are for renaming, not the first thing to read. Its own
          block, NOT inside the wrapping flex row below: an opened <details>
          there overlapped the digest buttons. */}
      {devices && devices.length > 0 && (
        <details className="lg:hidden mb-2" open={devicesOpen} onToggle={(e) => setDevicesOpen(e.currentTarget.open)}>
          <summary className="min-h-11 flex items-center cursor-pointer text-cap text-fg-muted">
            Devices <span className="font-mono tabular-nums ml-1">({devices.length})</span>
          </summary>
          {/* Rendered only while open: WebKit lays out a closed <details>'
              content (unpainted but measurable), which put phantom Rename
              buttons over the digest row. */}
          {devicesOpen && (
            <div className="flex items-center gap-x-3 gap-y-1 flex-wrap pb-2">
              {devices.map(d => <DeviceRow key={d.deviceId} deviceId={d.deviceId} name={d.name} />)}
            </div>
          )}
        </details>
      )}

      <div className="flex items-center justify-between gap-x-4 gap-y-2 flex-wrap mb-4">
        {devices && devices.length > 0 ? (
          <>
            <div className="flex items-center gap-x-3 gap-y-1 flex-wrap max-lg:hidden">
              <span className="text-cap text-fg-muted">Devices</span>
              {devices.map(d => <DeviceRow key={d.deviceId} deviceId={d.deviceId} name={d.name} />)}
            </div>
          </>
        ) : <span />}

        <div role="group" aria-label="Digest" className="flex items-center gap-2 flex-wrap">
          <span className="text-cap text-fg-muted">Digest</span>
          <div className="flex gap-0.5 p-0.5 rounded-lg bg-surface-2">
            {RANGES.map(r => (
              <Button
                key={r.label}
                size="sm"
                variant="ghost"
                onClick={() => {
                  // Read the clock ONCE, and not `now` from useNow, which is up to
                  // 30s stale: two Date.now() calls would make the range's own ends
                  // disagree about when "now" was.
                  const toMs = Date.now();
                  setDigestRange(r.label);
                  digest.mutate({ fromMs: toMs - r.hours * 3600_000, toMs });
                }}
                loading={digest.isPending && digestRange === r.label}
                disabled={digest.isPending}
              >
                {r.label}
              </Button>
            ))}
          </div>
        </div>
      </div>

      {(digests ?? []).length > 0 && (
        <div className="flex items-center gap-2 flex-wrap mb-4">
          <span className="text-cap text-fg-muted">Saved digests</span>
          {(digests ?? []).map(d => (
            <Button
              key={d.name}
              size="sm"
              variant="ghost"
              icon={FileText}
              pressed={openDigest === d.name}
              onClick={() => setOpenDigest(openDigest === d.name ? null : d.name)}
              className="font-mono"
            >
              {d.name.replace(/^digest-|\.md$/g, '')}
            </Button>
          ))}
        </div>
      )}

      {/* A digest takes a minute or two; say it is being built (LIBB-11). */}
      {digest.isPending && (
        <p role="status" className="text-cap text-fg-2 mb-4">
          Building the {digestRange ?? ''} digest. This reads every capture in the range and can take a minute or two.
        </p>
      )}

      {digest.data && !digest.isPending && (
        <DigestPanel text={digest.data.text} incomplete={digest.data.incomplete} />
      )}

      {digestFile && <DigestPanel text={digestFile.text} />}

      {groups.length === 0
        ? (
          <p className="text-body text-fg-2 rounded-lg border border-line dot-grid px-4 py-8 text-center">
            Nothing captured yet. Press the Rec key in the header to start
            recording on this device.
          </p>
        )
        : (
          <div className="space-y-5">
            {liveGroups.length > 0 && <div className="space-y-2">{liveGroups.map(g => card(g))}</div>}
            {earlierGroups.length > 0 && (
              <section className="space-y-2">
                {liveGroups.length > 0 && <h2 className="text-note font-semibold text-fg">Earlier</h2>}
                <div className="rounded-xl border border-line bg-surface divide-y divide-line">
                  {earlierGroups.map(g => card(g, true))}
                </div>
              </section>
            )}
          </div>
        )}

      {!sseConnected && (
        <p className="text-cap text-warn mt-4">
          Live updates are disconnected -- this list may be stale.
        </p>
      )}
    </div>
  );
}
