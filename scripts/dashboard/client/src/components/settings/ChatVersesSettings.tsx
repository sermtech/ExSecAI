import { useChatVersesSetting } from '../../hooks/useSettings';
import { useVerseCatalog } from '../../hooks/useVerseCatalog';
import { FeatureToggle } from '../ui/FeatureToggle';
import { Field, Select } from '../ui/Field';
import { CheckRow } from './controls';

const CUSTOM = 'custom';

/**
 * Settings > Chat > Bible verse (docs/plans/2026-10-29-chat-empty-state-verses.md):
 * the on/off switch (also in the chat's More options menu), a preset, the 66 books,
 * and the translation. Every change saves at once (useOptimisticSetting). The books,
 * presets and translations come from GET /api/verses/catalog, the server's one
 * definition, which also validates what is saved.
 */
export function ChatVersesSettings() {
  const { value, set } = useChatVersesSetting();
  const { data: catalog } = useVerseCatalog();
  if (!value || !catalog) return <div className="skeleton h-24 w-full rounded" aria-busy="true" />;

  const chosen = new Set(value.books);
  const preset = catalog.presets.find((p) => p.books.length === value.books.length && p.books.every((b) => chosen.has(b)))?.id ?? CUSTOM;
  const off = !value.enabled;
  // Canon order, whatever order the boxes were ticked in.
  const toggleBook = (code: string) => {
    const next = chosen.has(code) ? value.books.filter((b) => b !== code) : [...value.books, code];
    const order = new Map(catalog.books.map((b, i) => [b.code, i]));
    set({ ...value, books: next.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)) });
  };
  const ntStart = catalog.books.findIndex((b) => b.code === 'MAT');
  const groups = [
    { label: 'Old Testament', books: ntStart < 0 ? catalog.books : catalog.books.slice(0, ntStart) },
    { label: 'New Testament', books: ntStart < 0 ? [] : catalog.books.slice(ntStart) },
  ].filter((g) => g.books.length);

  return (
    <div className="flex flex-col gap-4">
      <FeatureToggle
        label="Bible verse in new chats"
        description="A random verse under the prompt suggestions in an empty chat."
        enabled={value.enabled}
        onToggle={() => set({ ...value, enabled: !value.enabled })}
      />
      <Field label="Books">
        <Select
          value={preset}
          disabled={off}
          onChange={(e) => {
            const p = catalog.presets.find((x) => x.id === e.target.value);
            if (p) set({ ...value, books: p.books });
          }}
        >
          {catalog.presets.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          {preset === CUSTOM && <option value={CUSTOM}>Custom</option>}
        </Select>
      </Field>
      {groups.map((g) => (
        <fieldset key={g.label} disabled={off} className="min-w-0">
          <legend className="text-cap font-medium text-fg-2 mb-1">{g.label}</legend>
          {/* Columns from the space the block actually has, never a viewport breakpoint:
              a docked chat panel leaves Settings far narrower than the window (ui/AGENTS.md). */}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-x-4">
            {g.books.map((b) => (
              <CheckRow
                key={b.code}
                checked={chosen.has(b.code)}
                // The server refuses an empty list, so the last ticked book stays ticked.
                disabled={off || (chosen.has(b.code) && chosen.size === 1)}
                onChange={() => toggleBook(b.code)}
              >
                <span className="text-body text-fg-2">{b.name}</span>
              </CheckRow>
            ))}
          </div>
        </fieldset>
      ))}
      <Field label="Translation">
        <Select value={value.translation} disabled={off} onChange={(e) => set({ ...value, translation: e.target.value })}>
          {catalog.translations.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
        </Select>
      </Field>
    </div>
  );
}
