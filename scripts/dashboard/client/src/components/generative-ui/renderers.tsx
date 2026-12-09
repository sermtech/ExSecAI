/**
 * React renderers for the show_ui component library -- how each component LOOKS. Names,
 * props and descriptions live in scripts/core/ui-library.js; uiLibrary.ts binds the two.
 */
import type { ComponentRenderer } from '@openuidev/react-lang';
import { useState, type ReactElement } from 'react';
import {
  Bar, BarChart as RBarChart, CartesianGrid, Legend, Line, LineChart as RLineChart,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import MarkdownView from '../markdown/MarkdownView';
import { FilePreviewModal } from '../files/FilePreviewModal';
import { Icon } from '../ui/Icon';
import { iconForKind, kindFromName, kindLabel } from '../../lib/file-types';
import { projectFileContentUrl, projectFileDownloadUrl, projectFileRawUrl } from '../../lib/api/content';

type Tone = 'neutral' | 'good' | 'warn' | 'bad';
interface Series { name: string; values: number[] }
interface ChartProps { labels: string[]; series: Series[]; title?: string }

const TONE_TEXT: Record<Tone, string> = {
  neutral: 'text-[var(--text-primary)]',
  good: 'text-[var(--status-success)]',
  warn: 'text-[var(--status-warning)]',
  bad: 'text-[var(--status-error)]',
};
const SERIES_COLORS = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)'];

/** labels + series (one value per label) -> recharts rows keyed by series name. */
function chartRows({ labels, series }: ChartProps) {
  return labels.map((label, i) => {
    const row: Record<string, string | number> = { label };
    for (const s of series) row[s.name] = s.values[i];
    return row;
  });
}

const Children: ComponentRenderer<{ children: unknown[] }> = ({ props, renderNode }) => (
  <>{props.children.map((c, i) => <div key={i} className="min-w-0">{renderNode(c)}</div>)}</>
);

export const Stack: ComponentRenderer<{ children: unknown[] }> = (p) => (
  <div className="flex flex-col gap-2 min-w-0"><Children {...p} /></div>
);

export const Row: ComponentRenderer<{ children: unknown[] }> = ({ props, renderNode }) => (
  <div className="flex flex-wrap gap-2 min-w-0">
    {props.children.map((c, i) => <div key={i} className="min-w-0 flex-1 basis-32">{renderNode(c)}</div>)}
  </div>
);

export const Card: ComponentRenderer<{ title: string; children: unknown[]; subtitle?: string }> = ({ props, renderNode }) => (
  <section className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-secondary)] p-2.5 min-w-0">
    <div className="font-medium text-[var(--text-primary)]">{props.title}</div>
    {props.subtitle && <div className="text-cap text-[var(--text-secondary)]">{props.subtitle}</div>}
    <div className="mt-2 flex flex-col gap-2 min-w-0">
      {props.children.map((c, i) => <div key={i} className="min-w-0">{renderNode(c)}</div>)}
    </div>
  </section>
);

// Text, List items and string Table cells take INLINE markdown: links (bare URLs too)
// are clickable and open a new tab; block syntax stays literal (MarkdownView inline).
export const Text: ComponentRenderer<{ content: string; tone?: Tone }> = ({ props }) => (
  <MarkdownView inline className={`break-words ${TONE_TEXT[props.tone ?? 'neutral']}`}>{props.content}</MarkdownView>
);

export const Stat: ComponentRenderer<{ label: string; value: string; note?: string; tone?: Tone }> = ({ props }) => (
  <div className="rounded-md bg-[var(--surface-wash)] px-2.5 py-2 min-w-0">
    <div className="text-cap text-[var(--text-secondary)] break-words">{props.label}</div>
    <div className={`text-lg font-semibold break-words ${TONE_TEXT[props.tone ?? 'neutral']}`}>{props.value}</div>
    {props.note && <div className="text-cap text-[var(--text-muted)] break-words">{props.note}</div>}
  </div>
);

// Fits instead of scrolling: the shell clips sideways overflow (components/ui/AGENTS.md).
export const Table: ComponentRenderer<{ columns: string[]; rows: (string | number)[][]; caption?: string }> = ({ props }) => (
  <table className="w-full table-fixed border-collapse text-cap">
    {props.caption && <caption className="text-left text-[var(--text-secondary)] mb-1">{props.caption}</caption>}
    <thead>
      <tr>
        {props.columns.map((c, i) => (
          <th key={i} className="text-left font-medium text-[var(--text-secondary)] border-b border-[var(--border-default)] px-1.5 py-1 break-words">{c}</th>
        ))}
      </tr>
    </thead>
    <tbody>
      {props.rows.map((row, r) => (
        <tr key={r} className="border-b border-[var(--border-default)] last:border-b-0">
          {row.map((cell, c) => (
            <td key={c} className="px-1.5 py-1 align-top text-[var(--text-primary)] [overflow-wrap:anywhere]">
              {typeof cell === 'string' ? <MarkdownView inline>{cell}</MarkdownView> : cell}
            </td>
          ))}
        </tr>
      ))}
    </tbody>
  </table>
);

function ChartFrame({ title, children }: { title?: string; children: ReactElement }) {
  return (
    <figure className="min-w-0">
      {title && <figcaption className="text-cap text-[var(--text-secondary)] mb-1">{title}</figcaption>}
      <div className="h-48 w-full">
        <ResponsiveContainer width="100%" height="100%">{children}</ResponsiveContainer>
      </div>
    </figure>
  );
}

const axis = { stroke: 'var(--text-muted)', fontSize: 11 };
// 140000 -> 140K: a full figure does not fit the axis and was clipped to its last digits.
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const yAxis = { ...axis, width: 40, tickFormatter: (v: number) => compact.format(v) };

export const BarChart: ComponentRenderer<ChartProps> = ({ props }) => (
  <ChartFrame title={props.title}>
    <RBarChart data={chartRows(props)}>
      <CartesianGrid strokeDasharray="3 3" stroke="var(--border-default)" />
      <XAxis dataKey="label" {...axis} />
      <YAxis {...yAxis} />
      <Tooltip />
      {props.series.length > 1 && <Legend />}
      {props.series.map((s, i) => (
        <Bar key={s.name} dataKey={s.name} fill={SERIES_COLORS[i % SERIES_COLORS.length]} radius={[2, 2, 0, 0]} />
      ))}
    </RBarChart>
  </ChartFrame>
);

export const LineChart: ComponentRenderer<ChartProps> = ({ props }) => (
  <ChartFrame title={props.title}>
    <RLineChart data={chartRows(props)}>
      <CartesianGrid strokeDasharray="3 3" stroke="var(--border-default)" />
      <XAxis dataKey="label" {...axis} />
      <YAxis {...yAxis} />
      <Tooltip />
      {props.series.length > 1 && <Legend />}
      {props.series.map((s, i) => (
        <Line key={s.name} type="monotone" dataKey={s.name} stroke={SERIES_COLORS[i % SERIES_COLORS.length]} strokeWidth={2} dot={false} />
      ))}
    </RLineChart>
  </ChartFrame>
);

export const List: ComponentRenderer<{ items: string[]; ordered?: boolean }> = ({ props }) => {
  const Tag = props.ordered ? 'ol' : 'ul';
  return (
    <Tag className={`${props.ordered ? 'list-decimal' : 'list-disc'} pl-5 text-[var(--text-primary)]`}>
      {props.items.map((item, i) => <li key={i} className="break-words"><MarkdownView inline>{item}</MarkdownView></li>)}
    </Tag>
  );
};

/**
 * A data-root file, opened in the app's own viewer READ-ONLY (a block only shows). The
 * kind from the name is only a hint for the card; the viewer asks the server.
 */
export const FileCard: ComponentRenderer<{ path: string; title?: string }> = ({ props }) => {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const name = props.path.slice(props.path.replace(/\\/g, '/').lastIndexOf('/') + 1);
  const kind = kindFromName(name);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex flex-col items-start gap-1.5 w-full min-w-0 rounded-md border border-line bg-surface px-2.5 py-2 text-left hover:bg-surface-2"
      >
        {kind === 'image' && !failed && (
          <img
            src={projectFileRawUrl(props.path)}
            alt={props.title ?? name}
            onError={() => setFailed(true)}
            className="max-h-48 max-w-full rounded object-contain"
          />
        )}
        <span className="flex items-center gap-2 min-w-0 max-w-full">
          <Icon icon={iconForKind(kind)} />
          <span className="flex flex-col min-w-0">
            {props.title && <span className="font-medium text-fg break-words">{props.title}</span>}
            <span className="text-cap text-fg-muted [overflow-wrap:anywhere]">{name}</span>
            {kind && <span className="text-cap text-fg-muted">{kindLabel(kind)}</span>}
          </span>
        </span>
        {failed && <span className="text-cap text-err [overflow-wrap:anywhere]">Could not load {props.path}</span>}
      </button>
      {open && (
        <FilePreviewModal
          isOpen
          readOnly
          onClose={() => setOpen(false)}
          filePath={props.path}
          getContentUrl={projectFileContentUrl}
          getRawUrl={projectFileRawUrl}
          getDownloadUrl={projectFileDownloadUrl}
          // Never called: readOnly offers no Edit and no Delete is passed.
          getSaveUrl={projectFileContentUrl}
          getDeleteUrl={() => ''}
        />
      )}
    </>
  );
};
