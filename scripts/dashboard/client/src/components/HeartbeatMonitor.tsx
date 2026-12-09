import { useState, type ReactNode } from 'react';
import { Activity, AlertCircle, CheckCircle, ChevronDown, FileText, Pause, Play } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchHeartbeatStatus, updateHeartbeatConfig } from '../lib/api';
import { heartbeatNextLabel } from '../lib/heartbeat-display';
import { timeAgo, formatDurationMs, stripMarkdown } from '../lib/format';
import { useToast } from '../hooks/useToast';
import type { HeartbeatStatus } from '../lib/types';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { Icon } from './ui/Icon';
import { HOME_ROW } from './home/home-ui';

/**
 * Home > System > Heartbeat: ONE row (calm redesign, 2026-10-27). It says the
 * state in a word, the agent, schedule, last and next run, and carries Resume
 * or Pause -- the same `enabled` flag Settings > Heartbeat writes. The old
 * panel's last-run result, multi-agent badge, findings, deliverables and
 * metrics sit behind "Show details"; a failed run's error stays visible.
 */
export default function HeartbeatMonitor() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [open, setOpen] = useState(false);
  const { data: status, isLoading, isError } = useQuery({
    queryKey: ['heartbeat-status'],
    queryFn: fetchHeartbeatStatus,
    refetchInterval: 60000,
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => updateHeartbeatConfig({ enabled }),
    onSuccess: (_d, enabled) => showToast('success', enabled ? 'Heartbeat resumed.' : 'Heartbeat paused.'),
    onError: (err: Error) => showToast('error', err.message),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['heartbeat-status'] });
      void qc.invalidateQueries({ queryKey: ['heartbeat-config'] });
    },
  });

  if (isLoading) {
    return (
      <div className={HOME_ROW} aria-busy="true">
        <span className="skeleton w-4 h-4 rounded-full shrink-0" />
        <span className="flex-1 space-y-1.5"><span className="skeleton block h-3 w-1/3 rounded" /><span className="skeleton block h-2.5 w-2/3 rounded" /></span>
      </div>
    );
  }

  // A failed fetch is not "not configured": say what we know, which is nothing.
  if (isError && !status) {
    return (
      <div className={HOME_ROW}>
        <Icon icon={AlertCircle} size="sm" className="text-fg-muted" />
        <span className="text-body">
          <span className="font-medium text-fg">Heartbeat</span>
          <span className="text-fg-muted"> &middot; </span>
          <span className="text-fg-muted">Couldn't load</span>
        </span>
      </div>
    );
  }

  if (!status?.configured) {
    return (
      <div className={HOME_ROW}>
        <Icon icon={AlertCircle} size="sm" className="text-fg-muted" />
        <span className="text-body text-fg-2">No heartbeat task configured</span>
      </div>
    );
  }

  const isPaused = status.status === 'paused';
  const isOverdue = status.status === 'overdue';
  const isFailed = status.resultStatus === 'Failed';
  const next = isPaused ? null : heartbeatNextLabel(status);
  const stateWord = isPaused ? 'Paused' : isOverdue ? 'Overdue' : 'Active';
  const hasDetails = Boolean(
    status.resultStatus || status.multiAgent || status.summary?.length || status.deliverables?.length || status.metrics,
  );

  return (
    <div>
      <div className={HOME_ROW}>
        <Icon
          icon={isPaused ? Pause : isOverdue ? AlertCircle : Activity}
          size="sm"
          className={isPaused ? 'text-fg-muted' : isOverdue ? 'text-warn' : 'text-ok'}
        />
        <div className="flex-1 min-w-0">
          <div className="text-body truncate">
            <span className="font-medium text-fg">Heartbeat</span>
            <span className="text-fg-muted"> &middot; </span>
            <span className={isOverdue ? 'text-warn' : 'text-fg-muted'}>{stateWord}</span>
          </div>
          <div className="text-cap text-fg-muted">
            <span className="font-mono">{status.agent || '--'}</span>
            {status.schedule && <> &middot; <span className="font-mono">{status.schedule}</span></>}
            {' '}&middot;{' '}
            <span title={status.lastRun ? new Date(status.lastRun).toLocaleString() : ''}>
              last run {status.lastRun ? timeAgo(status.lastRun) : 'never'}
            </span>
            {next && <> &middot; next {next}</>}
          </div>
        </div>
        <Button
          variant="ghost"
          size="sm"
          icon={isPaused ? Play : Pause}
          loading={toggle.isPending}
          onClick={() => toggle.mutate(isPaused)}
          className="shrink-0"
        >
          {isPaused ? 'Resume' : 'Pause'}
        </Button>
        {hasDetails && (
          <IconButton
            icon={ChevronDown}
            label={open ? 'Hide heartbeat details' : 'Show heartbeat details'}
            aria-expanded={open}
            onClick={() => setOpen(o => !o)}
            className={`shrink-0 [&_svg]:transition-transform ${open ? '[&_svg]:rotate-180' : ''}`}
          />
        )}
      </div>

      {isFailed && status.error && (
        <div className="flex items-start gap-2 px-2.5 max-lg:px-3.5 pb-2 text-cap pl-9 max-lg:pl-11">
          <Icon icon={AlertCircle} size="xs" className="text-err mt-0.5" />
          <span className="min-w-0 break-words">
            <span className="font-medium text-err">Last run failed &middot; {status.error.type}:</span>{' '}
            <span className="text-fg-2">{status.error.message}</span>
          </span>
        </div>
      )}

      {open && hasDetails && <HeartbeatDetails status={status} />}
    </div>
  );
}

function HeartbeatDetails({ status }: { status: HeartbeatStatus }) {
  const isFailed = status.resultStatus === 'Failed';
  return (
    <div className="px-2.5 max-lg:px-3.5 pb-3 pl-9 max-lg:pl-11 space-y-3 text-cap">
      {status.resultStatus && (
        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-1">
          <Fact label="Last run">
            <span className={`inline-flex items-center gap-1 ${isFailed ? 'text-err' : 'text-ok'}`}>
              <Icon icon={isFailed ? AlertCircle : CheckCircle} size="xs" />
              {status.resultStatus}
            </span>
          </Fact>
          <Fact label="Duration" mono>{status.durationMs ? formatDurationMs(status.durationMs) : '--'}</Fact>
          <Fact label="Tokens" mono>{status.cost?.tokens ? status.cost.tokens.toLocaleString() : '--'}</Fact>
          <Fact label="Cost" mono>{status.cost?.usd != null ? `$${status.cost.usd.toFixed(4)}` : '--'}</Fact>
        </dl>
      )}

      {status.multiAgent && (
        <div className="text-fg-2">
          <span className="text-fg-muted">Multi-agent: </span>
          <span>{`${status.multiAgent.pattern} - ${status.multiAgent.agents} agent${status.multiAgent.agents !== 1 ? 's' : ''}`}</span>
        </div>
      )}

      {status.summary && status.summary.length > 0 && (
        <div>
          <div className="text-fg-muted mb-1">Recent findings</div>
          <ul className="space-y-0.5 text-fg-2 list-disc pl-4">
            {status.summary.slice(0, 3).map((finding, i) => (
              <li key={i}><span className="line-clamp-1">{stripMarkdown(finding)}</span></li>
            ))}
          </ul>
        </div>
      )}

      {status.deliverables && status.deliverables.length > 0 && (
        <div>
          <div className="text-fg-muted mb-1">Deliverables</div>
          <ul className="space-y-0.5 text-fg-2">
            {status.deliverables.map((d, i) => (
              <li key={i} className="flex items-center gap-1.5 min-w-0">
                <Icon icon={FileText} size="xs" className="text-fg-muted" />
                <span className="line-clamp-1 font-mono">{d}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {status.metrics && (
        <dl className="grid grid-cols-3 gap-x-4">
          <Fact label="Tokens used" mono>{status.metrics.tokensUsed?.toLocaleString() || '0'}</Fact>
          <Fact label="Run cost" mono>{`$${status.metrics.costUsd?.toFixed(4) || '0.00'}`}</Fact>
          <Fact label="Files created" mono>{String(status.metrics.filesCreated || '0')}</Fact>
        </dl>
      )}
    </div>
  );
}

function Fact({ label, mono, children }: { label: string; mono?: boolean; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-fg-muted">{label}</dt>
      <dd className={`text-fg-2 truncate ${mono ? 'font-mono tabular-nums' : ''}`}>{children}</dd>
    </div>
  );
}
