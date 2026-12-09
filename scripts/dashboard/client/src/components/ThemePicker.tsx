import { useState } from 'react';
import { Check, ChevronRight, ChevronUp } from 'lucide-react';
import { Button } from './ui/Button';
import { useTheme } from '../hooks/useTheme';
import { THEMES, type Theme } from '../lib/themes';

// Tiny inline preview of a theme: background, a card surface, and the accent.
// data-theme-preview scopes that theme's index.css block onto this element, so
// the swatch shows its real palette whatever theme the page itself is in.
function Swatch({ theme }: { theme: Theme }) {
  return (
    <div data-theme-preview={theme.id} className="h-16 w-full rounded-md overflow-hidden flex items-stretch bg-bg">
      <div className="w-1/3 h-full bg-surface border-r border-line" />
      <div className="flex-1 p-2 flex flex-col justify-between">
        <div className="h-1.5 w-2/3 rounded-full bg-fg opacity-80" />
        <div className="flex gap-1">
          <span className="h-2.5 w-2.5 rounded-full bg-accent" />
          <span className="h-2.5 w-2.5 rounded-full bg-ok" />
          <span className="h-2.5 w-2.5 rounded-full bg-err" />
        </div>
      </div>
    </div>
  );
}

function ThemeCard({ theme, active, onSelect }: {
  theme: Theme; active: boolean; onSelect: () => void;
}) {
  return (
    <button
      onClick={onSelect}
      aria-pressed={active}
      className={`text-left rounded-xl border p-2 transition-all active:scale-[0.97] ${
        active
          ? 'border-fg'
          : 'border-line hover:border-line-strong'
      }`}
    >
      <Swatch theme={theme} />
      <div className="flex items-center justify-between mt-2">
        <div className="text-body font-medium text-fg">{theme.name}</div>
        {active && <Check aria-hidden="true" className="w-3.5 h-3.5 text-fg" />}
      </div>
      <div className="text-mini text-fg-muted leading-tight">{theme.blurb}</div>
    </button>
  );
}

const SECTIONS: { label: string; match: (t: Theme) => boolean }[] = [
  { label: 'Dark', match: t => t.mode === 'dark' && t.family === 'core' },
  { label: 'Gray', match: t => t.mode === 'dark' && t.family === 'gray' },
  { label: 'Editor classics', match: t => t.mode === 'dark' && t.family === 'classic' },
  { label: 'Modern', match: t => t.mode === 'dark' && t.family === 'modern' },
  { label: 'Light', match: t => t.mode === 'light' },
];

/** Shown before "All N themes" is opened: one of each kind, as in the approved
 *  design. The active theme is always added, so the current pick is visible. */
const FEATURED = ['midnight', 'ocean', 'ember', 'paper'];

export default function ThemePicker() {
  const { themeId, setTheme } = useTheme();
  const [showAll, setShowAll] = useState(false);
  const featured = THEMES.filter(t => FEATURED.includes(t.id) || t.id === themeId);

  return (
    <div className="space-y-4">
      {!showAll && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {featured.map(t => (
            <ThemeCard key={t.id} theme={t} active={themeId === t.id} onSelect={() => setTheme(t.id)} />
          ))}
        </div>
      )}
      {showAll && SECTIONS.map(({ label, match }) => (
        <div key={label}>
          <div className="text-xs font-medium text-fg-muted mb-2">{label}</div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {THEMES.filter(match).map(t => (
              <ThemeCard key={t.id} theme={t} active={themeId === t.id} onSelect={() => setTheme(t.id)} />
            ))}
          </div>
        </div>
      ))}
      <Button
        variant="ghost"
        size="sm"
        iconEnd={showAll ? ChevronUp : ChevronRight}
        aria-expanded={showAll}
        onClick={() => setShowAll(v => !v)}
      >
        {showAll ? 'Fewer themes' : `All ${THEMES.length} themes`}
      </Button>
    </div>
  );
}
