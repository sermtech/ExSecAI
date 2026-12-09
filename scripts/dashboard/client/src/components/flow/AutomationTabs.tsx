import { FileText, GitFork, History, ListOrdered, ShieldCheck, Timer } from 'lucide-react';

/**
 * The views of one automation: the canvas, and the four panels around it (when
 * it runs, its plan, its runs, its files) -- plus, on a phone, the STEPS list
 * that opens first (inspect first: the canvas is better on desktop).
 *
 * They live on THIS page rather than under a route each because they all belong
 * to the automation already selected in the rail and share its toolbar (the run
 * picker, Preview). The selection stays the URL's; the view is local, so a
 * reload lands on the canvas (the steps on a phone), which is where an edit is in flight.
 */
export type AutomationView = 'steps' | 'canvas' | 'when' | 'plan' | 'runs' | 'files';

const TABS: Array<{ view: AutomationView; label: string; icon: typeof Timer }> = [
  { view: 'steps', label: 'Steps', icon: ListOrdered },
  { view: 'canvas', label: 'Canvas', icon: GitFork },
  { view: 'when', label: 'When', icon: Timer },
  { view: 'plan', label: 'Plan', icon: ShieldCheck },
  { view: 'runs', label: 'Runs', icon: History },
  { view: 'files', label: 'Files', icon: FileText },
];

/** The desktop set: no Steps list, the canvas is the automation. */
const DESKTOP_VIEWS: AutomationView[] = ['canvas', 'when', 'plan', 'runs', 'files'];

export default function AutomationTabs({ view, onChange, views = DESKTOP_VIEWS, segmented = false }: {
  view: AutomationView;
  onChange: (next: AutomationView) => void;
  /** Which views to offer, in this order. */
  views?: AutomationView[];
  /** A phone: one full-width segmented control (no icons) instead of an underlined tab row. */
  segmented?: boolean;
}) {
  const shown = TABS.filter((t) => views.includes(t.view));
  if (segmented) {
    return (
      <div className="border-b border-line bg-surface px-3 py-2">
        <div role="tablist" aria-label="automation views" className="flex gap-0.5 rounded-lg bg-surface-2 p-0.5">
          {shown.map(({ view: v, label }) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              onClick={() => onChange(v)}
              className={`min-w-0 flex-1 truncate rounded-md px-1 text-cap font-medium coarse:min-h-11 fine:min-h-7 ${
                view === v ? 'bg-surface text-fg shadow-sm' : 'text-fg-2'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div role="tablist" aria-label="automation views" className="flex gap-1 overflow-x-auto border-b border-line bg-surface px-3 pt-1 pb-px">
      {shown.map(({ view: v, label, icon: Icon }) => (
        <button
          key={v}
          type="button"
          role="tab"
          aria-selected={view === v}
          onClick={() => onChange(v)}
          className={`inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-1.5 text-cap coarse:min-h-11 ${
            view === v
              ? 'border-fg font-semibold text-fg'
              : 'border-transparent text-fg-muted hover:text-fg-2'
          }`}
        >
          <Icon className="h-3.5 w-3.5" />{label}
        </button>
      ))}
    </div>
  );
}
