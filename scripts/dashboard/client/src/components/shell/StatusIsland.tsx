import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Activity, CalendarClock, ChevronRight, Gauge, HeartPulse, MapPin, MapPinOff, Moon, MonitorSmartphone,
  HelpCircle, Play, Repeat, Server, Sun, Terminal, WifiOff,
} from 'lucide-react';
import { useSchedulerStatus, useStartScheduler, useStopScheduler, useStatus } from '../../hooks/useEvents';
import { useFastMode } from '../../hooks/useFastMode';
import { useTheme } from '../../hooks/useTheme';
import { useHudData } from '../../hooks/useHudData';
import { useCommands } from '../../hooks/useCommands';
import { useCaptureDevice } from '../../hooks/useCaptureDevice';
import { useIsCompact } from '../../hooks/useIsMobile';
import { useToast } from '../../hooks/useToast';
import { useLocationSwitch } from '../LocationToggle';
import { fetchHeartbeatStatus, updateHeartbeatConfig, triggerSupervisor } from '../../lib/api';
import { heartbeatNextLabel } from '../../lib/heartbeat-display';
import { getDisplayName, getTaskLink, timeAgo } from '../../lib/format';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import BottomSheet from '../ui/BottomSheet';
import { DOT } from './shell-model';
import { useStreamStatus, type StreamStatus } from './useStreamStatus';


/**
 * THE STATUS ISLAND (calm redesign, 2026-10-27). One pill replaces the six header
 * chips (Fast, Location, Auto, the HUD ticker, theme, Run Now) and the collapsed
 * header's overflow menu. It READS AS A SENTENCE -- "Auto on . 1 running .
 * Location" -- and opens one panel that holds every control those chips held:
 *
 *   Now        running tasks, active Ralph loops, the factory stage and the last
 *              log line (everything the HUD ticker rotated through)
 *   Scheduler  the Auto switch                     Heartbeat  Resume / Pause
 *   Fast mode  the app-wide brief switch           Location   the three-state switch
 *   Services   a count, linking to Home's list (the controls live there, once)
 *   Theme      dark / light, and every theme in Settings
 *   This device the name this browser records under, managed on Captures
 *   footer     today's spend, and Run now (the supervisor trigger)
 *
 * Phoenix and Rec are NOT here: they stay in the header on every page (design
 * section 10; HeaderTransport). Desktop shows the panel as a popover under the
 * pill; a phone shows the same rows in a bottom sheet from a 44px status key.
 *
 * BOTH RENDER THROUGH A PORTAL ON document.body (calm fixes, 2026-10-27,
 * SHELL-02). Inside the sticky header they were capped by its stacking context
 * (z-header): the sidebar and a docked chat covered the sheet's labels while its
 * bare switches stayed clickable, and a floating chat covered the popover. The
 * popover is fixed under the pill at the overlay layer and follows it on resize.
 * Opening moves focus into the panel; Escape closes it and gives focus back to
 * the pill (SHELL-05).
 */
export default function StatusIsland({ compact: forceCompact = false }: {
  /** Show the 44px status key even on desktop: the header measured itself too narrow for the pill. */
  compact?: boolean;
}) {
  const isCompactScreen = useIsCompact();
  const compact = forceCompact || isCompactScreen;
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const summary = useIslandSummary();

  // The popover is fixed to the viewport, so it is placed from the pill's box
  // and re-placed when the window (or a docked panel) moves the pill.
  useLayoutEffect(() => {
    if (!open || compact) return;
    const measure = () => setAnchor(triggerRef.current?.getBoundingClientRect() ?? null);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open, compact]);

  // Into the panel on open, so Tab walks its rows rather than the header behind it.
  useEffect(() => {
    if (open && !compact) panelRef.current?.focus();
  }, [open, compact]);

  // Desktop popover: click outside and Escape close it.
  useEffect(() => {
    if (!open || compact) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || panelRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, compact]);

  const close = () => setOpen(false);
  // The sheet closes by Escape, the scrim or a drag; each returns focus to its key.
  const closeSheet = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  if (compact) {
    return (
      <>
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={`System status: ${summary.sentence}`}
          title={`System status: ${summary.sentence}`}
          className="relative before:absolute before:content-[''] before:-inset-px shrink-0 inline-flex items-center justify-center w-11 h-11 rounded-xl border border-line text-fg-2 transition-press active:scale-95"
        >
          <Icon icon={Activity} size="md" />
          <span
            aria-hidden="true"
            className={`absolute top-1.5 right-1.5 w-2 h-2 rounded-full ${summary.warning ? 'bg-warn' : summary.auto === 'on' ? 'bg-ok' : 'bg-fg-muted'}`}
          />
        </button>
        {open && createPortal(
          <BottomSheet onClose={closeSheet} label="System">
            <IslandPanel onNavigate={close} stream={summary.stream} />
          </BottomSheet>,
          document.body,
        )}
      </>
    );
  }

  return (
    <div className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`System status: ${summary.sentence}`}
        title={`System status: ${summary.sentence}`}
        className="inline-flex items-center gap-2 h-8 pl-2.5 pr-2 rounded-full bg-surface-2 border border-line hover:border-line-strong text-body font-medium text-fg whitespace-nowrap transition-press active:scale-[0.98]"
      >
        <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full ${summary.auto === 'on' ? 'bg-ok' : summary.auto === 'unknown' ? 'bg-warn' : 'bg-fg-muted'}`} />
        {pillSegments(summary).map((seg, i) => (
          <Fragment key={seg.key}>
            {i > 0 && <span aria-hidden="true" className="w-[3px] h-[3px] rounded-full bg-fg-muted" />}
            {seg.node}
          </Fragment>
        ))}
        <ChevronRight aria-hidden="true" className={`w-3.5 h-3.5 text-fg-muted transition-transform ${open ? '-rotate-90' : 'rotate-90'}`} />
      </button>
      {open && createPortal(
        <div
          ref={panelRef}
          role="dialog"
          aria-label="System"
          tabIndex={-1}
          style={anchor ? { top: anchor.bottom + 6, right: Math.max(8, window.innerWidth - anchor.right) } : undefined}
          className="fixed top-14 right-2 z-overlay w-[392px] max-w-[calc(100vw-16px)] max-h-[calc(100dvh-80px)] overflow-y-auto rounded-xl border border-line bg-surface shadow-[0_16px_40px_rgba(0,0,0,0.45)] focus:outline-none"
        >
          <IslandPanel onNavigate={close} stream={summary.stream} />
        </div>,
        document.body,
      )}
    </div>
  );
}

/**
 * What the pill says, from the same sources the panel reads. The sentence is
 * also the pill's accessible name, so "not working" is heard, not only seen in a
 * tooltip (CROSS-14). Fast mode joins it while on (SHELL-21: the old header had
 * a "Fast ON" chip), and a dead live-update stream says "Disconnected" (SHELL-07).
 */
function useIslandSummary() {
  const auto = useAutoState();
  const { runningTasks, activeRalphLoops } = useHudData();
  const location = useLocationSwitch();
  const fastMode = useFastMode();
  const stream = useStreamStatus();
  const fast = fastMode.enabled;
  const running = runningTasks.length + activeRalphLoops.length;
  const locationProblem = location.degraded;
  const parts: string[] = [];
  if (auto !== 'loading') parts.push(AUTO_WORD[auto]);
  if (fast) parts.push('Fast');
  if (running > 0) parts.push(`${running} running`);
  if (locationProblem) parts.push('Location not working');
  if (stream === 'disconnected') parts.push('Disconnected');
  return {
    auto, fast, running, locationProblem, locationDetail: location.detail, stream,
    warning: locationProblem || stream === 'disconnected' || auto === 'unknown',
    sentence: parts.join(', ') || 'Loading',
  };
}

/**
 * The scheduler as the island may state it. A FAILED status request is
 * 'unknown', never 'off' (orchestrator request, 2026-10-27): "Auto off" while
 * the server is unreachable is a false statement. Before the first answer it is
 * 'loading' and the pill says nothing about it. useSchedulerStatus seeds a
 * cached last value as placeholder data to avoid a flicker on load; that value
 * stands while loading, but not once the request has failed.
 */
type AutoState = 'on' | 'off' | 'unknown' | 'loading';
function useAutoState(): AutoState {
  const { data, isError } = useSchedulerStatus();
  if (isError) return 'unknown';
  if (!data) return 'loading';
  return data.enabled ? 'on' : 'off';
}
const AUTO_WORD: Record<Exclude<AutoState, 'loading'>, string> = {
  on: 'Auto on', off: 'Auto off', unknown: 'Scheduler status unknown',
};

/** The pill's visible pieces, in sentence order; each is icon + word where it warns (C3). */
function pillSegments(summary: ReturnType<typeof useIslandSummary>): { key: string; node: ReactNode }[] {
  const segs: { key: string; node: ReactNode }[] = [];
  if (summary.auto === 'on' || summary.auto === 'off') {
    segs.push({ key: 'auto', node: <span className={summary.auto === 'on' ? 'text-fg' : 'text-fg-2'}>{AUTO_WORD[summary.auto]}</span> });
  } else if (summary.auto === 'unknown') {
    segs.push({ key: 'auto', node: <span className="inline-flex items-center gap-1 text-warn"><Icon icon={HelpCircle} size="xs" />Status unknown</span> });
  }
  if (summary.fast) {
    segs.push({ key: 'fast', node: <span className="inline-flex items-center gap-1 text-fg-2"><Icon icon={Gauge} size="xs" />Fast</span> });
  }
  if (summary.running > 0) {
    segs.push({ key: 'running', node: <span className="text-fg-2"><span className="font-mono tabular-nums">{summary.running}</span> running</span> });
  }
  if (summary.locationProblem) {
    // Icon only (owner, 2026-10-27): the crossed-out pin is the word; the reason
    // is the tooltip, and "Location not working" stays in the pill's accessible name.
    segs.push({ key: 'location', node: <span className="inline-flex items-center text-warn" title={summary.locationDetail} data-testid="pill-location"><Icon icon={MapPinOff} size="xs" /></span> });
  }
  if (summary.stream === 'disconnected') {
    segs.push({ key: 'stream', node: <span className="inline-flex items-center gap-1 text-err"><Icon icon={WifiOff} size="xs" />Disconnected</span> });
  }
  return segs;
}

/** The panel header's connection word: icon + word, never colour alone (C3). */
const STREAM_WORD: Record<StreamStatus, { word: string; tone: string }> = {
  live: { word: 'Live', tone: 'text-fg-muted' },
  reconnecting: { word: 'Reconnecting', tone: 'text-warn' },
  disconnected: { word: 'Disconnected', tone: 'text-err' },
};

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="px-4 py-3 border-b border-line last:border-b-0">
      <div className="flex items-baseline justify-between gap-2 mb-1.5">
        <h3 className="text-body font-semibold text-fg">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** A labelled switch row: the whole row is the control (design Rule H2). */
function SwitchRow({ icon, label, detail, on, onToggle, disabled, tone }: {
  icon: typeof Gauge; label: ReactNode; detail?: ReactNode; on: boolean; onToggle: () => void; disabled?: boolean;
  tone?: 'warn';
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={onToggle}
      disabled={disabled}
      className="w-full flex items-center gap-3 py-2 coarse:min-h-14 text-left rounded-md disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <Icon icon={icon} size="sm" className={tone === 'warn' ? 'text-warn' : 'text-fg-muted'} />
      <span className="flex-1 min-w-0">
        <span className="block text-body font-medium text-fg">{label}</span>
        {detail && <span className="block text-xs text-fg-muted">{detail}</span>}
      </span>
      <span
        aria-hidden="true"
        className={`shrink-0 relative w-9 h-5 rounded-full transition-colors ${on ? 'bg-accent' : 'bg-surface-2 border border-line-strong'}`}
      >
        <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-bg shadow transition-[left] ${on ? 'left-[18px]' : 'left-0.5'}`} />
      </span>
    </button>
  );
}

function LinkRow({ to, icon, label, detail, onNavigate }: {
  to: string; icon: typeof Gauge; label: ReactNode; detail?: ReactNode; onNavigate: () => void;
}) {
  return (
    <Link
      to={to}
      onClick={onNavigate}
      className="flex items-center gap-3 py-2 coarse:min-h-12 rounded-md hover:bg-surface-2 -mx-2 px-2"
    >
      <Icon icon={icon} size="sm" className="text-fg-muted" />
      <span className="flex-1 min-w-0">
        <span className="block text-body font-medium text-fg">{label}</span>
        {detail && <span className="block text-xs text-fg-muted truncate">{detail}</span>}
      </span>
      <Icon icon={ChevronRight} size="sm" className="text-fg-muted" />
    </Link>
  );
}

/** `stream` comes from the island's one useStreamStatus, so pill and panel never disagree. */
function IslandPanel({ onNavigate, stream }: { onNavigate: () => void; stream: StreamStatus }) {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const qc = useQueryClient();
  const auto = useAutoState();
  const startScheduler = useStartScheduler();
  const stopScheduler = useStopScheduler();
  const fast = useFastMode();
  const location = useLocationSwitch();
  const { isDark, toggle: toggleTheme } = useTheme();
  const { runningTasks, activeRalphLoops, lastLogLine, factoryStatus } = useHudData();
  const { data: commands } = useCommands();
  const { data: status, isError: statusError } = useStatus();
  const { device } = useCaptureDevice();
  const { data: heartbeat } = useQuery({ queryKey: ['heartbeat-status'], queryFn: fetchHeartbeatStatus, refetchInterval: 60_000 });
  const heartbeatMut = useMutation({
    mutationFn: (enabled: boolean) => updateHeartbeatConfig({ enabled }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['heartbeat-status'] }); },
    onError: () => showToast('error', 'Could not change the heartbeat'),
  });

  const autoOn = auto === 'on';
  const running = (commands ?? []).filter((c) => c.running).length;
  const stopped = (commands ?? []).length - running;
  const hbPaused = heartbeat?.status === 'paused';
  const cost = status?.dailyCost;

  const runNow = async () => {
    try {
      await triggerSupervisor();
      showToast('success', 'Supervisor run started');
    } catch {
      showToast('error', 'Failed to trigger supervisor run');
    }
  };

  const go = (to: string) => { onNavigate(); navigate(to); };
  const nothingRunning = runningTasks.length === 0 && activeRalphLoops.length === 0 && !factoryStatus;

  return (
    <div className="text-fg">
      <div className="flex items-center justify-between px-4 pt-3 pb-1">
        <h2 className="text-title">System</h2>
        {/* The live-update connection, not the scheduler (that is the Scheduler row). */}
        <span className={`inline-flex items-center gap-1.5 text-xs ${STREAM_WORD[stream].tone}`} title="Live updates from the server">
          {stream === 'live'
            ? <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-ok" />
            : <Icon icon={WifiOff} size="xs" />}
          {STREAM_WORD[stream].word}
        </span>
      </div>

      <Section title="Now">
        {nothingRunning ? (
          <p className="text-body text-fg-muted py-1">Nothing is running right now.</p>
        ) : (
          <ul className="space-y-0.5">
            {runningTasks.map((t) => (
              <li key={t.name}>
                <button type="button" onClick={() => go(getTaskLink(t.name))} className="w-full flex items-center gap-2 py-1.5 coarse:min-h-11 text-left text-body hover:text-fg text-fg-2">
                  <Icon icon={Play} size="xs" className="text-ok" />
                  <span className="truncate">{getDisplayName(t.name)}</span>
                  <span className="ml-auto text-xs text-fg-muted">task</span>
                </button>
              </li>
            ))}
            {activeRalphLoops.map((loop) => (
              <li key={loop.id}>
                <button type="button" onClick={() => go(`/ralph-loops/${loop.id}`)} className="w-full flex items-center gap-2 py-1.5 coarse:min-h-11 text-left text-body hover:text-fg text-fg-2">
                  <Icon icon={Repeat} size="xs" className="text-ok" />
                  <span className="truncate">{loop.name}</span>
                  <span className="ml-auto text-xs text-fg-muted">Ralph loop</span>
                </button>
              </li>
            ))}
            {factoryStatus && <li className="text-xs text-fg-muted py-1">{factoryStatus}</li>}
          </ul>
        )}
        {lastLogLine && (
          <button type="button" onClick={() => go('/settings?section=logs')} className="mt-1 w-full flex items-center gap-2 py-1 coarse:min-h-11 text-left text-xs text-fg-muted hover:text-fg-2" title="Open system logs">
            <Icon icon={Terminal} size="xs" />
            <span className="font-mono truncate">{lastLogLine}</span>
          </button>
        )}
      </Section>

      <Section title="Automatic work">
        <SwitchRow
          icon={CalendarClock}
          label="Scheduler"
          detail={auto === 'unknown' ? 'Status unknown -- the server did not answer'
            : auto === 'loading' ? 'Checking...'
            : autoOn ? 'Starts tasks on their schedule' : 'Paused -- scheduled tasks will not start'}
          on={autoOn}
          onToggle={() => (autoOn ? stopScheduler.mutate() : startScheduler.mutate())}
          // Flipping a switch whose state is not known would be a guess.
          disabled={auto === 'unknown' || auto === 'loading' || startScheduler.isPending || stopScheduler.isPending}
        />
        <div className="flex items-center gap-3 py-2 coarse:min-h-14">
          <Icon icon={HeartPulse} size="sm" className="text-fg-muted" />
          <span className="flex-1 min-w-0">
            <span className="block text-body font-medium">
              Heartbeat <span className="font-normal text-fg-muted">{DOT}{hbPaused ? 'Paused' : heartbeat?.status === 'overdue' ? 'Overdue' : heartbeat?.configured ? 'Active' : 'Not set up'}</span>
            </span>
            {/* Two lines, not a truncation: the useful part (next run) is at the end (SHELL-18). */}
            {heartbeat?.configured && (
              <span className="block text-xs text-fg-muted line-clamp-2 break-words">
                <span className="font-mono">{heartbeat.agent ?? 'agent'}</span>
                {heartbeat.schedule ? `${DOT}${heartbeat.schedule}` : ''}
                {heartbeat.lastRun ? `${DOT}last ${timeAgo(heartbeat.lastRun)}` : ''}
                {!hbPaused && heartbeat ? `${DOT}${heartbeatNextLabel(heartbeat)}` : ''}
              </span>
            )}
          </span>
          {heartbeat?.configured && (
            <Button size="sm" variant="secondary" loading={heartbeatMut.isPending} onClick={() => heartbeatMut.mutate(hbPaused)}>
              {hbPaused ? 'Resume' : 'Pause'}
            </Button>
          )}
          {heartbeat && !heartbeat.configured && (
            <Link
              to="/settings?section=budget&setting=heartbeat"
              onClick={onNavigate}
              className="shrink-0 text-xs text-fg-2 underline underline-offset-2 hover:text-fg coarse:py-3"
            >
              Set up
            </Link>
          )}
        </div>
      </Section>

      <Section title="This device">
        <SwitchRow
          icon={Gauge}
          label="Fast mode"
          detail="Brief, focused answers app-wide"
          on={fast.enabled}
          onToggle={fast.toggle}
          disabled={fast.isPending}
        />
        <SwitchRow
          icon={MapPin}
          label={<>Location{location.degraded && <span className="font-normal text-warn">{DOT}not working</span>}</>}
          detail={location.detail}
          on={location.enabled}
          onToggle={location.toggle}
          disabled={location.isPending}
          tone={location.degraded ? 'warn' : undefined}
        />
        <LinkRow
          to="/captures"
          icon={MonitorSmartphone}
          label="Device name"
          detail={device?.deviceName ? `${device.deviceName}${DOT}rename on Captures` : `Not named yet${DOT}set on Captures`}
          onNavigate={onNavigate}
        />
      </Section>

      <Section title="Services">
        <LinkRow
          to="/bench?services=open"
          icon={Server}
          label={commands ? <><span className="font-mono tabular-nums">{running}</span> running, <span className="font-mono tabular-nums">{stopped}</span> stopped</> : 'Loading services...'}
          detail="Start, stop, add and edit on the bench"
          onNavigate={onNavigate}
        />
      </Section>

      <Section
        title="Theme"
        aside={<Link to="/settings?section=appearance" onClick={onNavigate} className="text-xs text-fg-muted hover:text-fg-2 coarse:py-3">All 32 themes</Link>}
      >
        <div role="group" aria-label="Light or dark" className="inline-flex rounded-lg border border-line p-0.5 bg-bg">
          {([['dark', Moon, 'Dark'], ['light', Sun, 'Light']] as const).map(([mode, glyph, text]) => {
            const active = (mode === 'dark') === isDark;
            return (
              <button
                key={mode}
                type="button"
                aria-pressed={active}
                onClick={() => { if (!active) toggleTheme(); }}
                className={`inline-flex items-center gap-1.5 h-7 coarse:h-11 px-3 rounded-md text-body ${active ? 'bg-surface-2 text-fg font-medium' : 'text-fg-muted hover:text-fg-2'}`}
              >
                <Icon icon={glyph} size="xs" />{text}
              </button>
            );
          })}
        </div>
      </Section>

      <div className="flex items-center gap-3 px-4 py-3 border-t border-line bg-surface-2/40 rounded-b-xl">
        <span className="flex-1 min-w-0 text-xs text-fg-muted">
          {cost ? (
            <>
              <span className="font-mono tabular-nums text-fg-2">${cost.today.toFixed(2)}</span> today
              {cost.budgetEnabled ? <>{DOT}<span className="font-mono tabular-nums">${cost.budget.toFixed(2)}</span> budget</> : `${DOT}no budget`}
            </>
          ) : statusError ? 'Spend unavailable' : 'Loading spend...'}
        </span>
        <Button size="sm" variant="primary" icon={Play} onClick={() => { void runNow(); }} title="Run Now - trigger a supervisor run">
          Run now
        </Button>
      </div>
    </div>
  );
}
