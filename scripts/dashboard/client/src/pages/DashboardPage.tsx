import { useState } from 'react';
import { CloudOff, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { useNow } from '../hooks/useNow';
import { useHome, useHomeRefresh } from '../hooks/useHome';
import { serverErrorMessage } from '../hooks/useWorkflowContext';
import { Button } from '../components/ui/Button';
import { Icon } from '../components/ui/Icon';
import BottomSheet from '../components/ui/BottomSheet';
import { greeting } from '../components/home/home-model';
import { panelColumns, todaySummary } from '../components/home/today-model';
import { AgentsLine } from '../components/home/AgentsLine';
import { WeatherCard } from '../components/home/WeatherCard';
import { AgendaPanel } from '../components/home/AgendaPanel';
import { MailPanel } from '../components/home/MailPanel';
import { TasksPanel } from '../components/home/TasksPanel';
import { TodosPanel } from '../components/home/TodosPanel';
import { LinksPanel } from '../components/home/LinksPanel';
import { HomeSettingsForm } from '../components/home/HomeSettingsForm';
import type { HomePanelSetting, HomeSnapshot } from '../lib/types/home';

/**
 * Home, "Today" (2026-10-28; spec docs/plans/2026-10-28-home-today.md, approved
 * mock docs/design/mockups/2026-10-28-home-today/home-today.html): the owner's
 * day at a glance. A greeting and ONE sentence (`today-model.ts#todaySummary`),
 * the weather, one Agents line that links to the bench (`/bench`, where Home's
 * agent sections moved, D9), then the panels.
 *
 * Data: ONE snapshot, `GET /api/home` plus the `home` stream topic
 * (`hooks/useHome.ts`). Google is read once a day and on Refresh; nothing here
 * polls Google. Each panel says where its source stands: skeleton while the
 * snapshot loads, "Not loaded" when it never arrived, "Refreshing" while a read
 * runs, and a failed account's last good data labelled with its own time.
 *
 * LAYOUT (DESIGN-SYSTEM rule A3): the page root is the `@container`. At 880px
 * of PAGE width, two columns: agenda and mail in the main one, tasks, todos and
 * links in the 340px side one, each column in `settings.panels` order, hidden
 * panels left out, each list cut to its `rows` with "N more". Below that, one
 * column in the same order. The body has NO accent fill (calm rule C1): Refresh
 * and Customize are neutral buttons.
 */
export default function DashboardPage() {
  const homeQ = useHome();
  const refresh = useHomeRefresh();
  const now = new Date(useNow(60_000));
  const [customizing, setCustomizing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const snap = homeQ.data;
  const failed = Boolean(homeQ.isError) && !snap;
  const summary = todaySummary(snap, now);
  const refreshing = Boolean(snap?.google.refreshing) || refresh.isPending;

  const doRefresh = async () => {
    setRefreshError(null);
    try {
      await refresh.mutateAsync();
    } catch (err) {
      setRefreshError(serverErrorMessage(err));
    }
  };

  const panel = (p: HomePanelSetting) => {
    const props = { snap, failed, rows: p.rows, now };
    switch (p.id) {
      case 'agenda': return <AgendaPanel key={p.id} {...props} />;
      case 'mail': return <MailPanel key={p.id} {...props} />;
      case 'tasks': return <TasksPanel key={p.id} {...props} />;
      case 'todos': return <TodosPanel key={p.id} {...props} />;
      case 'links': return <LinksPanel key={p.id} rows={p.rows} />;
      default: return null;
    }
  };
  const columns = snap ? panelColumns(snap.settings) : null;

  return (
    <div className="@container mx-auto w-full max-w-[1040px] lg:pt-4 space-y-6 lg:space-y-7">
      <header className="flex flex-wrap items-end gap-x-6 gap-y-4">
        <div className="flex-1 basis-[360px] min-w-0 space-y-1.5" aria-busy={!snap && !failed}>
          <h1 className="text-heading lg:text-display font-semibold text-fg">{greeting(now)}</h1>
          {summary
            ? (
              <p className="text-lead text-fg-2">
                <strong className="font-semibold text-fg">{summary.lead}</strong>{summary.rest && ` ${summary.rest}`}
              </p>
            )
            : failed
              ? (
                <p role="alert" className="flex items-center gap-2 text-body text-fg-2">
                  <Icon icon={CloudOff} size="sm" className="text-fg-muted" />
                  Couldn&apos;t load Home: {serverErrorMessage(homeQ.error)}
                </p>
              )
              : <div className="skeleton h-4 w-full max-w-xl rounded" />}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button size="sm" variant="secondary" icon={RefreshCw} loading={refreshing} disabled={!snap || refreshing} onClick={() => void doRefresh()}>
              {refreshing ? 'Refreshing' : 'Refresh'}
            </Button>
            <Button size="sm" variant="ghost" icon={SlidersHorizontal} disabled={!snap} onClick={() => setCustomizing(true)}>
              Customize
            </Button>
            {refreshError && <span role="alert" className="text-cap text-err">Couldn&apos;t refresh: {refreshError}</span>}
          </div>
        </div>
        {(!snap || snap.settings.weather.enabled) && (
          <WeatherCard weather={snap?.weather} loading={!failed} now={now} />
        )}
      </header>

      <AgentsLine now={now.getTime()} />

      <div data-home-grid className="flex flex-col gap-7 @min-[880px]:grid @min-[880px]:grid-cols-[minmax(0,1fr)_340px] @min-[880px]:gap-12">
        <div className="flex flex-col gap-7 min-w-0">
          {columns ? columns.main.map(panel) : <LoadingColumn snap={snap} failed={failed} now={now} ids={['agenda', 'mail']} />}
        </div>
        <div className="flex flex-col gap-7 min-w-0">
          {columns ? columns.side.map(panel) : <LoadingColumn snap={snap} failed={failed} now={now} ids={['tasks', 'todos']} />}
        </div>
      </div>

      {customizing && snap && (
        <BottomSheet
          label="Customize Home"
          onClose={() => setCustomizing(false)}
          className="lg:max-w-[640px] lg:mx-auto"
          header={(
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-title font-semibold text-fg">Customize Home</h2>
              <Button size="sm" variant="ghost" onClick={() => setCustomizing(false)}>Done</Button>
            </div>
          )}
        >
          <HomeSettingsForm settings={snap.settings} accounts={snap.google.accounts} taskLists={snap.google.taskLists} />
        </BottomSheet>
      )}
    </div>
  );
}

/** Before the snapshot (and so the panel order) arrives: the default panels as skeletons, or "Not loaded". */
function LoadingColumn({ snap, failed, now, ids }: {
  snap: HomeSnapshot | undefined;
  failed: boolean;
  now: Date;
  ids: ('agenda' | 'mail' | 'tasks' | 'todos')[];
}) {
  const props = { snap, failed, rows: 3, now };
  return (
    <>
      {ids.map((id) => {
        if (id === 'agenda') return <AgendaPanel key={id} {...props} />;
        if (id === 'mail') return <MailPanel key={id} {...props} />;
        if (id === 'tasks') return <TasksPanel key={id} {...props} />;
        return <TodosPanel key={id} {...props} />;
      })}
    </>
  );
}
