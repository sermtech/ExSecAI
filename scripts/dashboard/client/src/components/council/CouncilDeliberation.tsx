import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, Play, Square, Trash2, Bookmark, Sparkles, Pencil,
  ChevronDown, ArrowDown, Send, MessageSquare, User, Columns3, Maximize2, Clock, Minus, Plus, SlidersHorizontal,
} from 'lucide-react';
import {
  useCouncil, useStartCouncil, useStopCouncil, useContinueCouncil, useDeleteCouncil, useInjectCouncil, useSaveCouncilAsTemplate,
  useExportCouncilVerdict, useScheduleCouncil, useUnscheduleCouncil, useUpdateCouncil,
} from '../../hooks/useCouncils';
import SchedulePresetPicker from '../SchedulePresetPicker';
import { useCouncilStream } from '../../hooks/useCouncilStream';
import { useModels } from '../../hooks/useModels';
import { useSettings } from '../../hooks/useSettings';
import type { CouncilMode, LiveStatus, CouncilStatus, CouncilLevelBackend } from '../../lib/types';
import BackendModelControl from '../workspace/AgentLane/BackendModelControl';
import {
  resolveCouncilBackend, resolveCouncilModel, resolveSeatBackend, resolveSeatModel,
  describeBackend, describeModel,
} from './council-cascade';
import { DropdownMenu } from '../DropdownMenu';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { NameInputDialog } from '../ui/NameInputDialog';
import { useToast } from '../../hooks/useToast';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { OverflowMenu } from '../ui/OverflowMenu';
import BottomSheet from '../ui/BottomSheet';
import { StatusWord } from '../flow/StatusWord';
import { usePageTitle } from '../../hooks/usePageTitle';
import { Avatar } from './council-ui';
import { LIVE_STATUS_META, MODES, buildSeatColors } from './council-meta';
import { DeliberationBody, PanelPreview } from './CouncilModes';
import { VerdictRail } from './VerdictRail';

const REST_STATUS: Record<CouncilStatus, LiveStatus> = {
  idle: 'idle', running: 'deliberating', complete: 'complete', stopped: 'complete', failed: 'failed',
};
const PRIMARY_ICON: Record<string, typeof MessageSquare> = { transcript: MessageSquare, stage: User, columns: Columns3 };
// The composer's borderless input: 32px with a mouse, 44px and 16px text on a
// finger (iOS zooms the page into a smaller input on focus).
const COMPOSER_INPUT = 'flex-1 min-w-0 h-8 coarse:min-h-11 bg-transparent outline-none text-body coarse:text-lead text-fg placeholder:text-fg-muted disabled:text-fg-muted';

export function CouncilDeliberation({ councilId, onBack, onEdit }: { councilId: string; onBack: () => void; onEdit: () => void }) {
  const { data: council, isLoading, refetch } = useCouncil(councilId);
  const running = council?.status === 'running';
  const { live } = useCouncilStream(councilId, !!running);
  const startMut = useStartCouncil();
  const stopMut = useStopCouncil();
  const continueMut = useContinueCouncil();
  const deleteMut = useDeleteCouncil();
  const injectMut = useInjectCouncil();
  const saveTplMut = useSaveCouncilAsTemplate();
  const exportMut = useExportCouncilVerdict();
  const scheduleMut = useScheduleCouncil();
  const unscheduleMut = useUnscheduleCouncil();
  const updateMut = useUpdateCouncil();
  const { showToast } = useToast();
  const { models } = useModels();
  const { data: settings } = useSettings();

  // null = the council's own default view; set once the user picks one. Derived
  // rather than copied in by an effect, so a refetch never overwrites the choice
  // and a council that loads after mount still opens in its default view.
  const [modeChoice, setMode] = useState<CouncilMode | null>(null);
  const [continueDraft, setContinueDraft] = useState('');
  const [continueRounds, setContinueRounds] = useState(2);
  // null = follow the verdict (hidden when none, auto-shown when one lands); once
  // the user toggles, their explicit choice takes over.
  const [verdictOverride, setVerdictOverride] = useState<boolean | null>(null);
  const [draft, setDraft] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [tplOpen, setTplOpen] = useState(false);
  const [cascadeModelOpen, setCascadeModelOpen] = useState(false);
  // A model edit still being typed. null = nothing pending. See setCouncilModel.
  const [pendingModel, setPendingModel] = useState<{ spec: string | null } | null>(null);

  // A PHONE folds the view choice, the council harness and the panel into one sheet,
  // so the transcript starts on the first screen (BUILD-23).
  const [phoneSheet, setPhoneSheet] = useState(false);
  usePageTitle(council?.name);

  const scrollRef = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(true);

  const mode: CouncilMode = modeChoice ?? council?.defaultMode ?? 'transcript';

  const messages = useMemo(() => {
    // When running, always trust the live stream (which resets then replays), so
    // the previous run's REST snapshot never flashes after Start.
    if (running) return live.messages;
    return council?.messages ?? [];
  }, [running, live.messages, council?.messages]);
  const streaming = useMemo(() => (running ? live.streaming : {}), [running, live.streaming]);
  const speakingId = running ? live.speakingId : null;
  const liveStatus: LiveStatus = running ? (live.status === 'idle' ? 'deliberating' : live.status) : REST_STATUS[council?.status ?? 'idle'];
  const verdict = (running ? live.verdict : null) ?? council?.verdict ?? null;
  const verdictError = running ? live.verdictError : null;
  const currentRound = running ? live.currentRound : council?.currentRound ?? 0;

  const panel = useMemo(() => council?.panel ?? [], [council?.panel]);
  const colors = useMemo(() => buildSeatColors(panel), [panel]);

  // auto-scroll while pinned
  useEffect(() => {
    if (pinned && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages, streaming, pinned]);

  // When a run ends, the live stream sets live.done but council.status stays stale
  // at 'running' (REST detail has no SSE/poll). Refetch to pull the final
  // status/transcript/verdict so `running` flips false and the Continue composer
  // returns. live.done resets on the next run's stream re-open, so this fires once
  // per run-end -- repeatable indefinitely. Mirrors TaskDetailPage's refetch-on-
  // status-transition pattern.
  useEffect(() => { if (live.done) refetch(); }, [live.done, refetch]);

  // The rail follows the verdict by default (hidden when idle/empty so it isn't
  // wasting ~30% of the width; auto-shown when a verdict lands). The toggle only
  // sets an explicit override when it differs from the auto state, so closing the
  // rail before a verdict exists never blocks the auto-show once one lands.
  const showVerdict = verdictOverride ?? !!verdict;

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    setPinned(el.scrollHeight - el.scrollTop - el.clientHeight < 120);
  };
  const jumpToLatest = () => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  if (isLoading || !council) {
    return <div className="flex-1 flex items-center justify-center text-sm text-fg-muted">Loading…</div>;
  }

  const sm = LIVE_STATUS_META[liveStatus];

  // Council-level tier of the harness/model cascade. Seats that pin their own
  // value ignore it; seats set to Inherit follow it. Editing is refused by the
  // server with 409 mid-run, and the engine re-saves the council after every
  // turn, so a mid-run edit is a lost-write race -- the control is disabled.
  const settingsModel = settings?.default_model ?? null;
  const councilBackendValue: CouncilLevelBackend = council.backend ?? 'pi';
  const councilBackendR = resolveCouncilBackend(council.backend);
  const setCouncilBackend = (b: CouncilLevelBackend) =>
    updateMut.mutate({ id: councilId, patch: { backend: b } });

  // Two pickers sit behind this one callback and they emit changes very
  // differently. The Pi ModelPicker emits ONE change per deliberate selection,
  // so it commits straight away. The Claude Code field is free text and emits
  // one change PER KEYSTROKE -- each of which used to be a PUT that rewrote
  // council.json -- so it is held as a draft and committed when the popover
  // closes (chosen over a debounce: no timer can fire after unmount, race the
  // 409 running-guard, or land after the user walked away).
  const claudeModelIsFreeText = councilBackendValue === 'claude-code';
  const setCouncilModel = (spec: string | null) => {
    if (claudeModelIsFreeText) { setPendingModel({ spec }); return; }
    updateMut.mutate({ id: councilId, patch: { model: spec } });
  };
  const onModelOpenChange = (open: boolean) => {
    setCascadeModelOpen(open);
    if (open || !pendingModel) return;
    const spec = pendingModel.spec;
    setPendingModel(null);
    if (spec !== (council.model ?? null)) updateMut.mutate({ id: councilId, patch: { model: spec } });
  };
  // While a draft is open the control shows what the user typed, not what is saved.
  const shownModel = pendingModel ? pendingModel.spec : council.model;
  const shownModelR = resolveCouncilModel(shownModel, settingsModel);
  const sendInject = () => {
    if (!draft.trim() || !running) return;
    injectMut.mutate({ id: councilId, content: draft.trim(), sender: 'You' });
    setDraft('');
  };
  // Continue is available once a council has produced a transcript and isn't running.
  const canContinue = !running && messages.length > 0 && (council.status === 'complete' || council.status === 'stopped');
  const doContinue = () => {
    if (continueMut.isPending) return;
    continueMut.mutate({ id: councilId, message: continueDraft.trim() || undefined, rounds: continueRounds });
    setContinueDraft('');
  };
  const copyVerdict = () => {
    if (verdict) { navigator.clipboard?.writeText(verdict.markdown); showToast('success', 'Verdict copied'); }
  };
  const saveVerdictToMemory = () => {
    if (verdict) exportMut.mutate(councilId);
  };
  const downloadVerdict = () => {
    if (!verdict) return;
    const blob = new Blob([verdict.markdown], { type: 'text/markdown' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${council.name.replace(/[^a-z0-9-]+/gi, '-').toLowerCase()}-verdict.md`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const secondaryModes = MODES.filter(m => !m.primary);

  // Council-level harness + model (applies to every seat set to Inherit). Drawn as a
  // row from md up, and inside the phone sheet below it.
  const runsOn = (
    <>
      <span className="text-cap font-medium text-fg-muted">Runs on</span>
      <BackendModelControl
        backend={councilBackendValue}
        onBackendChange={setCouncilBackend}
        model={shownModel}
        onModelChange={setCouncilModel}
        models={models}
        modelOpen={cascadeModelOpen}
        onModelOpenChange={onModelOpenChange}
        showDot={false}
        disabled={running}
        modelButtonLabel={`Model: ${describeModel(shownModelR)}`}
        modelPlaceholder="Inherit the Settings default"
        modelButtonWidthClass="max-w-[320px]"
      />
      <span className="text-mini text-fg-muted">
        {`${describeBackend(councilBackendR)} for every seat set to Inherit; a seat that pins its own harness or model keeps it.`}
      </span>
      {running && (
        <span className="text-mini font-semibold text-warn">
          Locked while the council runs -- it applies from the next run.
        </span>
      )}
    </>
  );
  const panelChips = panel.map(s => {
    const spoke = messages.some(m => m.speaker === s.id);
    const speaking = speakingId === s.id;
    const sb = resolveSeatBackend(s.backend, council.backend);
    const smodel = resolveSeatModel(s.model, council.model, settingsModel);
    return (
      <span key={s.id}
        title={`${s.label} runs on ${describeBackend(sb)}, model ${describeModel(smodel)}`}
        className="inline-flex items-center gap-2 flex-shrink-0 max-w-full px-2.5 py-1 rounded-full border border-line text-xs font-medium">
        <Avatar label={s.label} color={colors[s.id]} size={18} speaking={speaking} />
        {s.label}
        <span className="text-micro font-mono font-medium text-fg-muted">{describeModel(smodel)}</span>
        <span className="text-micro font-medium text-fg-muted">{speaking ? 'speaking' : spoke ? 'done' : 'waiting'}</span>
      </span>
    );
  });
  const verdictToggle = (
    <Button size="sm" variant="secondary" pressed={showVerdict} icon={Sparkles} className="ml-auto"
      onClick={() => { const next = !showVerdict; setVerdictOverride(next === !!verdict ? null : next); }}>
      Verdict
    </Button>
  );
  const modeLabel = MODES.find(m => m.key === mode)?.label ?? 'Transcript';

  return (
    <main className="flex-1 flex flex-col min-w-0">
      {/* header -- wraps below lg: the name takes its own row on a phone, the
          meta, status and actions flow under it (every action 44px on touch). */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 sm:px-5 py-3 border-b border-line">
        <div className="flex items-center gap-2 min-w-0 basis-full lg:basis-0 lg:flex-1">
          <IconButton icon={ArrowLeft} label="Back to councils" onClick={onBack} className="md:hidden shrink-0" />
          <div className="flex-1 min-w-0">
            <h1 className="text-note font-semibold truncate" title={council.name}>{council.name}</h1>
            {council.question && council.question !== council.name && <div className="text-cap text-fg-2 truncate" title={council.question}>{council.question}</div>}
          </div>
        </div>
        <span className="text-cap font-mono text-fg-muted">round {currentRound}/{council.rounds}</span>
        {council.cost && council.cost.total.turns > 0 && (
          <span
            className="text-cap font-mono text-fg-muted"
            title={`${council.cost.total.input.toLocaleString()} in / ${council.cost.total.output.toLocaleString()} out over ${council.cost.total.turns} turn(s)`}
          >
            ${council.cost.total.totalUsd.toFixed(council.cost.total.totalUsd < 0.1 ? 3 : 2)} - {(council.cost.total.totalTokens / 1000).toFixed(1)}k tok
          </span>
        )}
        {running && live.concludedBy && (
          <span className="text-cap text-fg-muted">ended by {live.concludedBy}</span>
        )}
        {/* The build area's one status vocabulary: an icon and a word, as on the rail. */}
        <StatusWord status={sm.status} label={sm.label} />
        <div className="flex flex-wrap items-center gap-2">
          {running ? (
            <Button size="sm" variant="secondary" icon={Square} onClick={() => stopMut.mutate(councilId)}>Stop</Button>
          ) : (
            // The one accent control: Start on a fresh council. Once there is a
            // transcript, Continue (in the composer) carries the accent instead.
            <Button size="sm" variant={council.status === 'idle' ? 'primary' : 'secondary'} icon={Play} onClick={() => startMut.mutate(councilId)} disabled={startMut.isPending}>
              {council.status === 'idle' ? 'Start' : 'Run again'}
            </Button>
          )}
          {!running && <Button size="sm" variant="ghost" icon={Pencil} onClick={onEdit}>Edit</Button>}
          <DropdownMenu
            title="Schedule this council"
            // Icon-only below md, so the actions fit one row and the menu does not wrap alone (BUILD-23).
            trigger={<Button size="sm" variant="secondary" icon={Clock} aria-haspopup="menu" aria-label={council.schedule ? `Schedule: ${council.schedule}` : 'Schedule'}><span className="max-md:sr-only">{council.schedule || 'Schedule'}</span></Button>}
            panelClassName="w-64">
            {(close) => (
              <SchedulePresetPicker
                currentSchedule={council.schedule || undefined}
                onSchedule={(s) => { scheduleMut.mutate({ id: councilId, schedule: s }); close(); }}
                onUnschedule={() => { unscheduleMut.mutate(councilId); close(); }}
                onCancel={close}
              />
            )}
          </DropdownMenu>
          <OverflowMenu
            label={council.name}
            size="sm"
            actions={[
              { label: 'Save as template', icon: Bookmark, onSelect: () => setTplOpen(true) },
              { label: 'Delete', icon: Trash2, danger: true, onSelect: () => setConfirmDelete(true) },
            ]}
          />
        </div>
      </div>

      {/* A PHONE: one row -- the view, the harness and the panel behind one sheet, the
          verdict toggle beside it -- so the transcript starts on the first screen. */}
      <div className="md:hidden flex items-center gap-2 px-3 py-2 border-b border-line bg-surface">
        <Button size="sm" variant="secondary" icon={SlidersHorizontal} iconEnd={ChevronDown} aria-haspopup="dialog" aria-label={`View and harness: ${modeLabel}`} onClick={() => setPhoneSheet(true)}>
          {modeLabel}
        </Button>
        {verdictToggle}
      </div>
      {phoneSheet && (
        <BottomSheet onClose={() => setPhoneSheet(false)} label="View and harness">
          <div className="px-4 pb-6 pt-1 space-y-4">
            <div role="group" aria-label="View" className="flex flex-col">
              <div className="text-cap font-semibold text-fg-2 mb-1">View</div>
              {MODES.map(m => (
                <button key={m.key} type="button" aria-pressed={mode === m.key}
                  onClick={() => { setMode(m.key); setPhoneSheet(false); }}
                  className={`w-full text-left px-3 min-h-11 rounded-md text-body ${mode === m.key ? 'bg-surface-2 text-fg font-medium' : 'text-fg-2'}`}>
                  {m.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">{runsOn}</div>
            {panel.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-cap font-medium text-fg-muted basis-full">Panel</span>
                {panelChips}
              </div>
            )}
          </div>
        </BottomSheet>
      )}

      {/* mode bar */}
      <div className="max-md:hidden flex flex-wrap items-center gap-2 sm:gap-3 px-3 sm:px-5 py-2 border-b border-line bg-surface">
        <div role="group" aria-label="View" className="inline-flex bg-surface-2 rounded-lg p-0.5">
          {MODES.filter(m => m.primary).map(m => {
            const Icon = PRIMARY_ICON[m.key] || MessageSquare;
            return (
              <button key={m.key} type="button" onClick={() => setMode(m.key)} aria-pressed={mode === m.key}
                className={`relative before:absolute before:inset-0 before:content-[''] inline-flex items-center gap-1.5 text-cap font-semibold px-3 py-1.5 coarse:min-h-11 rounded-md transition-press active:scale-[0.97] ${mode === m.key ? 'bg-surface text-fg' : 'text-fg-2 hover:text-fg'}`}>
                <Icon className="w-3.5 h-3.5" />{m.label}
              </button>
            );
          })}
        </div>
        <DropdownMenu
          title="More views"
          trigger={
            <Button size="sm" variant="secondary" pressed={secondaryModes.some(m => m.key === mode)} icon={Maximize2} iconEnd={ChevronDown} aria-haspopup="menu">
              More views
            </Button>
          }
          panelClassName="w-48">
          {(close) => (
            <>
              {secondaryModes.map(m => (
                <button key={m.key} type="button" onClick={() => { setMode(m.key); close(); }}
                  className={`w-full text-left px-3 py-2 coarse:min-h-11 text-body rounded-md hover:bg-[var(--nav-hover-bg)] active:opacity-70 ${mode === m.key ? 'text-fg font-medium' : 'text-fg-2 hover:text-fg'}`}>
                  {m.label}
                </button>
              ))}
            </>
          )}
        </DropdownMenu>
        {verdictToggle}
      </div>

      {/* council-level harness + model (applies to every seat set to Inherit) */}
      {/* Not while the phone sheet is open: it holds the same control, and two would share one popover state. */}
      {!phoneSheet && (
        <div className="max-md:hidden flex flex-wrap items-center gap-2 px-3 sm:px-5 py-2 border-b border-line bg-surface">
          {runsOn}
        </div>
      )}

      {/* panel state strip */}
      {panel.length > 0 && (
        <div className="max-md:hidden flex flex-wrap lg:flex-nowrap items-center gap-2 px-3 sm:px-5 py-2 border-b border-line lg:overflow-x-auto">
          <span className="text-cap font-medium text-fg-muted flex-shrink-0">Panel</span>
          {panelChips}
        </div>
      )}

      {/* body + verdict */}
      {/* Below lg the transcript keeps its own 60dvh scroller (so following a live
          run still works) and the verdict stacks under it at full width; at lg
          they sit side by side as before. */}
      <div className="flex flex-col lg:flex-row lg:flex-1 lg:min-h-0">
        <div className="lg:flex-1 min-w-0 flex flex-col relative">
          <div ref={scrollRef} onScroll={onScroll} className={`h-[60dvh] lg:h-auto lg:flex-1 overflow-y-auto ${council.status === 'idle' && messages.length === 0 ? 'dot-grid' : ''}`}>
            {council.status === 'idle' && messages.length === 0
              ? <PanelPreview panel={panel} colors={colors} />
              : <DeliberationBody mode={mode} messages={messages} streaming={streaming} speakingId={speakingId} panel={panel} colors={colors} currentRound={currentRound} />}
          </div>
          {!pinned && (
            <div className="absolute bottom-[78px] left-1/2 -translate-x-1/2">
              <Button size="sm" variant="secondary" icon={ArrowDown} onClick={jumpToLatest}>Jump to latest</Button>
            </div>
          )}
          <div className="max-w-[680px] mx-auto w-full px-3 sm:px-6 pt-2 pb-4">
            {running ? (
              <div className="flex items-center gap-2.5 bg-[var(--bg-input)] border border-line rounded-xl px-2.5 py-1.5 focus-within:border-accent">
                <input value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') sendInject(); }}
                  aria-label="Add your voice"
                  placeholder="Add your voice — lands at the next round boundary…"
                  className={COMPOSER_INPUT} />
                <IconButton icon={Send} label="Send to the council" variant="primary" onClick={sendInject} disabled={!draft.trim()} />
              </div>
            ) : canContinue ? (
              <div className="bg-[var(--bg-input)] border border-line rounded-xl px-3 py-2 focus-within:border-accent">
                <input value={continueDraft} onChange={e => setContinueDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') doContinue(); }}
                  aria-label="Context for the next rounds"
                  placeholder="Add context to steer the next rounds (optional)…"
                  className={`w-full ${COMPOSER_INPUT}`} />
                <div className="flex flex-wrap items-center justify-between gap-2 mt-2">
                  <div className="inline-flex items-center gap-1.5 text-cap text-fg-muted">
                    <span>Continue</span>
                    <span className="inline-flex items-center gap-1">
                      <IconButton icon={Minus} label="Fewer rounds" variant="secondary" size="sm" onClick={() => setContinueRounds(r => Math.max(1, r - 1))} />
                      <span className="w-6 text-center font-mono tabular-nums text-fg-2">{continueRounds}</span>
                      <IconButton icon={Plus} label="More rounds" variant="secondary" size="sm" onClick={() => setContinueRounds(r => Math.min(12, r + 1))} />
                    </span>
                    <span>more round{continueRounds === 1 ? '' : 's'}</span>
                  </div>
                  <Button size="sm" variant="primary" icon={Play} onClick={doContinue} disabled={continueMut.isPending}>
                    {continueMut.isPending ? 'Continuing…' : 'Continue'}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2.5 bg-[var(--bg-input)] border border-line rounded-xl px-2.5 py-1.5 opacity-60">
                <input disabled aria-label="Add your voice" placeholder="Start the council to add your voice"
                  className={COMPOSER_INPUT} />
              </div>
            )}
          </div>
        </div>
        {showVerdict && <VerdictRail verdict={verdict} status={liveStatus} verdictError={verdictError} onCopy={copyVerdict} onSaveToMemory={saveVerdictToMemory} onDownload={downloadVerdict} savingToMemory={exportMut.isPending} />}
      </div>

      {confirmDelete && (
        <ConfirmDialog title={`Delete "${council.name}"?`} message="This removes the council and its transcript. This cannot be undone." confirmLabel="Delete"
          onConfirm={() => { deleteMut.mutate(councilId); setConfirmDelete(false); onBack(); }} onClose={() => setConfirmDelete(false)} />
      )}
      {tplOpen && (
        <NameInputDialog title="Save as template" defaultValue={`${council.name} template`}
          onSave={(name) => { saveTplMut.mutate({ id: councilId, name }); setTplOpen(false); }} onClose={() => setTplOpen(false)} />
      )}
    </main>
  );
}
