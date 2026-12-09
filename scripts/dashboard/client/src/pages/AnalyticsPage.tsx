import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, XCircle } from 'lucide-react';
import { useDailyCosts, useCostSummary, useAnalytics } from '../hooks/useEvents';
import { useIsMobile } from '../hooks/useIsMobile';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, LineChart, Line, PieChart, Pie, Cell } from 'recharts';
import { Icon } from '../components/ui/Icon';

const DATE_RANGES = [
  { label: '7d', value: 7 },
  { label: '30d', value: 30 },
  { label: '90d', value: 90 },
  { label: 'All', value: 0 },
] as const;

// Chart chrome reads the theme: ticks in the muted ink, a hairline grid, the
// tooltip on the pane colour. Series use the theme's chart tokens, so every
// theme decides its own palette and Midnight / Paper stay calm.
const AXIS_TICK = { fontSize: 11, fill: 'var(--text-muted)' };
const GRID = 'var(--border-default)';
const TOOLTIP_STYLE = {
  background: 'var(--bg-secondary)',
  border: '1px solid var(--border-default)',
  color: 'var(--text-primary)',
  borderRadius: 8,
  fontSize: 12,
};
const SERIES = { cost: 'var(--chart-1)', input: 'var(--chart-2)', output: 'var(--chart-3)' };
const OUTCOME_COLORS = ['var(--status-success)', 'var(--status-error)'];

/** Where the budget is set: Settings opens on the section named in the URL. */
const BUDGET_SETTINGS = '/settings?section=budget';

/** Fit a label to the chart's label column; the tooltip carries the full one. */
function clip(label: string, max: number): string {
  return label.length > max ? `${label.slice(0, max - 3)}...` : label;
}

/** A surface panel (prototype `.card`). */
const CARD = 'rounded-xl border border-line bg-surface p-4';

function formatTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K';
  return String(n);
}

/**
 * Where today's spend sits against the budget, as a WORD and a colour -- never
 * the colour alone. Under 80% is ordinary; 80-100% is near; past it is over.
 */
function budgetState(pct: number): { word: string | null; bar: string; text: string } {
  if (pct >= 100) return { word: 'Over budget', bar: 'bg-err', text: 'text-err' };
  if (pct >= 80) return { word: 'Near budget', bar: 'bg-warn', text: 'text-warn' };
  return { word: null, bar: 'bg-fg-2', text: 'text-fg-2' };
}

export default function AnalyticsPage() {
  const [days, setDays] = useState(30);
  const { data: dailyCosts } = useDailyCosts(days || 9999);
  const { data: costSummary } = useCostSummary();
  const { data: analytics } = useAnalytics(days);
  // Counted apart from runs since LIBA-05: a chat turn has no status, and
  // counting each as a Completed run read "Runs 7,249, 100% success".
  const chatTurns = analytics?.chatTurns;
  const isMobile = useIsMobile();
  // The ledger's own total says money was spent; an empty daily series beside
  // it is a gap in the breakdown, not a day without cost (LIBA-03).
  const spentInRange = (analytics?.summaryStats.totalCost ?? 0) > 0;
  // A fluid label column: 160px left a phone ~150px for bars and still clipped.
  const labelWidth = isMobile ? 104 : 200;
  const labelChars = isMobile ? 16 : 30;

  const budgetOn = !!costSummary?.budgetEnabled && costSummary.budget > 0;
  const rawPct = costSummary && costSummary.budget > 0 ? (costSummary.today / costSummary.budget) * 100 : 0;
  const costPct = Math.min(100, rawPct);
  const state = budgetState(rawPct);

  const pieData = analytics ? [
    { name: 'Completed', value: analytics.successRate.completed },
    { name: 'Failed', value: analytics.successRate.failed },
  ].filter(d => d.value > 0) : [];

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5">
      {/* Header with date range selector */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-heading font-semibold text-fg">Analytics</h1>
        {/* One tinted housing, the selected range a raised neutral surface
            (prototype `.seg`): 28px for a mouse; on a finger 44px tall and 48px
            wide, with a square hit layer per segment for WebKit. */}
        <div role="group" aria-label="Date range" className="inline-flex p-0.5 gap-0.5 rounded-lg bg-surface-2 border border-line">
          {DATE_RANGES.map((r) => (
            <button
              key={r.value}
              type="button"
              aria-pressed={days === r.value}
              onClick={() => setDays(r.value)}
              className={`relative before:absolute before:content-[''] before:-inset-px h-7 coarse:min-h-11 coarse:min-w-12 px-3 rounded-md text-cap font-medium transition-colors active:opacity-70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
                days === r.value ? 'bg-surface text-fg shadow-sm' : 'text-fg-2 hover:text-fg'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {/* Today */}
      <section aria-labelledby="analytics-today" className={CARD}>
        <div className="flex items-baseline justify-between gap-2">
          <h2 id="analytics-today" className="text-note font-semibold text-fg">Today</h2>
          <span className="text-cap text-fg-muted">
            <span className="font-mono tabular-nums">{costSummary?.sessionCount || 0}</span> sessions today
          </span>
        </div>
        <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="font-mono tabular-nums text-display text-fg">${costSummary?.today?.toFixed(2) || '0.00'}</span>
          <span className="text-body text-fg-2">
            spent
            {budgetOn ? (
              <> of <span className="font-mono tabular-nums">${costSummary!.budget.toFixed(2)}</span> budget &middot; <span className="font-mono tabular-nums">${costSummary!.remaining.toFixed(2)}</span> remaining</>
            ) : costSummary && costSummary.budget > 0 ? (
              // Set but switched off is not "no budget" (CROSS-12).
              <> &middot; Budget off (<span className="font-mono tabular-nums">${costSummary.budget.toFixed(2)}</span> set)</>
            ) : (
              <> &middot; no budget set</>
            )}
          </span>
          {budgetOn && state.word && <span className={`text-body font-medium ${state.text}`}>{state.word}</span>}
          <span className="flex-1" />
          {!budgetOn && (
            <Link to={BUDGET_SETTINGS} className="inline-flex items-center min-h-6 coarse:min-h-11 text-body text-fg-2 hover:text-fg hover:underline">
              {costSummary && costSummary.budget > 0 ? 'Budget settings' : 'Set a budget'}
            </Link>
          )}
        </div>
        {budgetOn && (
          <div
            role="meter"
            aria-label="Today's spend against the budget"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(costPct)}
            aria-valuetext={`${Math.round(rawPct)}% of budget${state.word ? ` (${state.word})` : ''}`}
            className="mt-3 h-1.5 w-full rounded-full bg-surface-2 overflow-hidden"
          >
            <div className={`h-full rounded-full transition-all ${state.bar}`} style={{ width: `${costPct}%` }} />
          </div>
        )}
      </section>

      {/* Summary stats */}
      {analytics && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <StatCard label="Total cost" value={`$${analytics.summaryStats.totalCost.toFixed(2)}`} />
          <StatCard
            label="Runs"
            value={String(analytics.summaryStats.totalRuns)}
            note={chatTurns && chatTurns.count > 0 ? `plus ${chatTurns.count.toLocaleString()} chat turns ($${chatTurns.cost.toFixed(2)})` : undefined}
          />
          <StatCard label="Avg cost / run" value={`$${analytics.summaryStats.avgCostPerRun.toFixed(4)}`} />
          <StatCard label="Avg tokens / run" value={formatTokens(analytics.summaryStats.avgTokensPerRun)} />
        </div>
      )}

      {/* Daily cost */}
      <ChartCard title="Cost by day">
        {/* An empty ledger must say so: a blank grid reads as a broken chart. */}
        {dailyCosts && dailyCosts.length === 0 ? (
          <div className="h-[200px] flex items-center justify-center text-center text-body text-fg-muted px-4">
            {spentInRange
              ? 'Daily breakdown unavailable: the ledger records a total for this range but no per-day rows.'
              : 'No daily cost recorded in this range'}
          </div>
        ) : (
        <ResponsiveContainer width="100%" height={200}>
          <BarChart data={dailyCosts || []}>
            <CartesianGrid strokeDasharray="3 3" stroke={GRID} vertical={false} />
            <XAxis dataKey="date" tick={AXIS_TICK} tickFormatter={d => d.slice(5)} stroke={GRID} />
            <YAxis tick={AXIS_TICK} tickFormatter={v => `$${v}`} stroke={GRID} />
            <Tooltip contentStyle={TOOLTIP_STYLE} cursor={{ fill: 'var(--nav-hover-bg)' }} formatter={(v: number | undefined) => [`$${(v ?? 0).toFixed(4)}`, 'Cost']} />
            <Bar dataKey="total_usd" fill={SERIES.cost} radius={[3, 3, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
        )}
      </ChartCard>

      {/* Performance */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        <ChartCard title="Success rate">
          {analytics && analytics.successRate.total > 0 ? (
            <>
              <ResponsiveContainer width="100%" height={180}>
                <PieChart>
                  <Pie data={pieData} innerRadius={50} outerRadius={70} dataKey="value" paddingAngle={2} stroke="none">
                    {pieData.map((d, i) => <Cell key={d.name} fill={OUTCOME_COLORS[d.name === 'Completed' ? 0 : 1] ?? OUTCOME_COLORS[i]} />)}
                  </Pie>
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                </PieChart>
              </ResponsiveContainer>
              <div className="flex justify-center gap-4 text-cap">
                <span className="inline-flex items-center gap-1 text-ok">
                  <Icon icon={CheckCircle2} size="xs" /> <span className="font-mono tabular-nums">{analytics.successRate.completed}</span> completed
                </span>
                <span className="inline-flex items-center gap-1 text-err">
                  <Icon icon={XCircle} size="xs" /> <span className="font-mono tabular-nums">{analytics.successRate.failed}</span> failed
                </span>
              </div>
              <div className="text-center text-cap text-fg-muted mt-1">
                <span className="font-mono tabular-nums">{Math.round((analytics.successRate.completed / analytics.successRate.total) * 100)}%</span> success rate
              </div>
            </>
          ) : (
            <div className="h-[180px] flex items-center justify-center text-body text-fg-muted">No data yet</div>
          )}
        </ChartCard>

        <ChartCard title="Token usage" className="lg:col-span-2">
          <ResponsiveContainer width="100%" height={200}>
            <LineChart data={analytics?.tokensByDate || []}>
              <CartesianGrid strokeDasharray="3 3" stroke={GRID} vertical={false} />
              <XAxis dataKey="date" tick={AXIS_TICK} tickFormatter={d => d.slice(5)} stroke={GRID} />
              <YAxis tick={AXIS_TICK} tickFormatter={v => formatTokens(v as number)} stroke={GRID} />
              <Tooltip
                contentStyle={TOOLTIP_STYLE}
                formatter={(v: number | undefined) => [formatTokens(v ?? 0), undefined]}
                labelFormatter={l => `Date: ${l}`}
              />
              <Line type="monotone" dataKey="input" name="Input" stroke={SERIES.input} strokeWidth={2} dot={false} />
              <Line type="monotone" dataKey="output" name="Output" stroke={SERIES.output} strokeWidth={2} dot={false} />
            </LineChart>
          </ResponsiveContainer>
          <div className="flex justify-center gap-6 text-cap text-fg-2 mt-1">
            <LegendItem color={SERIES.input}>Input <span className="font-mono tabular-nums">{formatTokens(analytics?.summaryStats.totalInputTokens || 0)}</span></LegendItem>
            <LegendItem color={SERIES.output}>Output <span className="font-mono tabular-nums">{formatTokens(analytics?.summaryStats.totalOutputTokens || 0)}</span></LegendItem>
          </div>
        </ChartCard>
      </div>

      {/* Cost per task */}
      {analytics && analytics.costPerTask.length > 0 && (
        <ChartCard title="Cost per task (top 15)">
          <ResponsiveContainer width="100%" height={Math.max(200, analytics.costPerTask.length * 32)}>
            <BarChart data={analytics.costPerTask} layout="vertical">
              <CartesianGrid strokeDasharray="3 3" stroke={GRID} horizontal={false} />
              <XAxis type="number" tick={AXIS_TICK} tickFormatter={v => `$${v}`} stroke={GRID} />
              <YAxis
                type="category"
                dataKey="name"
                tick={{ fontSize: 11, fill: 'var(--text-secondary)' }}
                tickFormatter={(l: string) => clip(l, labelChars)}
                width={labelWidth}
                stroke={GRID}
              />
              <Tooltip
                contentStyle={TOOLTIP_STYLE}
                cursor={{ fill: 'var(--nav-hover-bg)' }}
                formatter={(v: number | undefined, _name: string | undefined, props: unknown) => {
                  const p = (props as { payload?: { runs?: number; avgCost?: number } })?.payload;
                  return [`$${(v ?? 0).toFixed(4)} total | ${p?.runs || 0} runs | $${(p?.avgCost || 0).toFixed(4)} avg`, 'Cost'];
                }}
              />
              <Bar dataKey="totalCost" fill={SERIES.cost} radius={[0, 3, 3, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>
      )}

      {/* Recent runs */}
      {analytics && analytics.recentRuns.length > 0 && (
        <section aria-labelledby="analytics-recent" className="space-y-2">
          <h2 id="analytics-recent" className="text-note font-semibold text-fg">Recent runs</h2>
          <div className="rounded-xl border border-line bg-surface overflow-hidden">
            {/* Below lg the same rows are stacked. Seven columns need 724px; the
                shell clips at the 390px viewport edge, so a sideways-scrolling
                table left the right half unreachable. No column is dropped --
                every value moves into the row. */}
            <ul className="lg:hidden divide-y divide-line">
              {analytics.recentRuns.map((run, i) => (
                <li key={i} className="px-3 py-2.5 space-y-1">
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-body font-medium text-fg break-words min-w-0">{run.task}</span>
                    <RunStatus status={run.status} />
                  </div>
                  <div className="font-mono tabular-nums text-cap text-fg-muted">{new Date(run.date).toLocaleString()}</div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono tabular-nums text-cap text-fg-2">
                    <span className="text-fg">${run.cost.toFixed(4)}</span>
                    <span>in {run.inputTokens.toLocaleString()}</span>
                    <span>out {run.outputTokens.toLocaleString()}</span>
                    <span>tools {run.toolCalls || '--'}</span>
                  </div>
                </li>
              ))}
            </ul>

            <div className="hidden lg:block">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-line">
                    <Th>Task</Th>
                    <Th>Date</Th>
                    <Th>Status</Th>
                    <Th right>Cost</Th>
                    <Th right>Tokens in</Th>
                    <Th right>Tokens out</Th>
                    <Th right>Tools</Th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {analytics.recentRuns.map((run, i) => (
                    <tr key={i} className="hover:bg-surface-2 transition-colors">
                      <td className="px-3 py-2.5 text-body text-fg">{run.task}</td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-cap text-fg-muted whitespace-nowrap">{new Date(run.date).toLocaleString()}</td>
                      <td className="px-3 py-2.5"><RunStatus status={run.status} /></td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-body text-right text-fg">${run.cost.toFixed(4)}</td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-body text-right text-fg-2">{run.inputTokens.toLocaleString()}</td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-body text-right text-fg-2">{run.outputTokens.toLocaleString()}</td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-body text-right text-fg-2">{run.toolCalls || '--'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

function StatCard({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface px-4 py-3">
      <div className="text-cap text-fg-muted">{label}</div>
      <div className="mt-0.5 font-mono tabular-nums text-title font-semibold text-fg">{value}</div>
      {note && <div className="mt-0.5 text-cap text-fg-muted">{note}</div>}
    </div>
  );
}

function ChartCard({ title, className = '', children }: { title: string; className?: string; children: ReactNode }) {
  return (
    <section className={`${CARD} ${className}`}>
      <h2 className="mb-3 text-note font-semibold text-fg">{title}</h2>
      {children}
    </section>
  );
}

/** A series key: a short line in the series colour beside its name and total. */
function LegendItem({ color, children }: { color: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden="true" className="inline-block w-3 h-0.5 rounded-full" style={{ backgroundColor: color }} />
      {children}
    </span>
  );
}

/** A run's outcome: an icon AND the word, in the status colour. */
function RunStatus({ status }: { status: string }) {
  const ok = status === 'Completed';
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 text-cap font-medium ${ok ? 'text-ok' : 'text-err'}`}>
      <Icon icon={ok ? CheckCircle2 : XCircle} size="xs" /> {status}
    </span>
  );
}

function Th({ children, right = false }: { children: ReactNode; right?: boolean }) {
  return (
    <th className={`px-3 py-2 text-cap font-medium text-fg-muted ${right ? 'text-right' : 'text-left'}`}>{children}</th>
  );
}
