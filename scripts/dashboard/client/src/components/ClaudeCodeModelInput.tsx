import { useState } from 'react';

const PRESETS = ['sonnet', 'opus', 'haiku', 'default'] as const;

export interface ClaudeCodeModelInputProps {
  value: string | null;
  onChange: (value: string | null) => void;
  compact?: boolean;
}

export default function ClaudeCodeModelInput({
  value,
  onChange,
  compact = false,
}: ClaudeCodeModelInputProps) {
  const isPreset = value != null && (PRESETS as readonly string[]).includes(value);
  const [customActive, setCustomActive] = useState<boolean>(value != null && !isPreset);
  const [customDraft, setCustomDraft] = useState<string>(isPreset ? '' : (value ?? ''));

  // coarse:min-h-11 is design rule H2 (44px on a finger); the square
  // border-box before: layer is the WebKit rounded hit-test fix (ui/AGENTS.md).
  const touch = "relative before:absolute before:content-[''] before:-inset-px coarse:min-h-11";
  const pillBase = compact
    ? `${touch} px-2 py-1 text-cap rounded border active:scale-[0.97] transition-transform duration-100`
    : `${touch} px-3 py-1.5 text-body rounded border active:scale-[0.97] transition-transform duration-100`;
  // Calm redesign: the picked option is the raised surface, not an accent tint.
  const selected = 'bg-surface-2 border-line-strong text-fg font-medium';
  const unselected = 'bg-[var(--nav-hover-bg)] border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--surface-strong)]';

  const pickPreset = (p: string) => {
    setCustomActive(false);
    setCustomDraft('');
    onChange(p);
  };

  const pickDefault = () => {
    setCustomActive(false);
    setCustomDraft('');
    onChange(null);
  };

  const startCustom = () => {
    setCustomActive(true);
    if (!isPreset && value) setCustomDraft(value);
    if (customDraft) onChange(customDraft);
  };

  const onCustomChange = (v: string) => {
    setCustomDraft(v);
    onChange(v.trim() ? v.trim() : null);
  };

  const isDefaultSelected = value == null && !customActive;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={pickDefault}
          aria-pressed={isDefaultSelected}
          className={`${pillBase} ${isDefaultSelected ? selected : unselected}`}
        >
          Claude Code default
        </button>
        {PRESETS.filter(p => p !== 'default').map(p => (
          <button
            key={p}
            type="button"
            onClick={() => pickPreset(p)}
            aria-pressed={value === p && !customActive}
            className={`${pillBase} ${value === p && !customActive ? selected : unselected}`}
          >
            {p}
          </button>
        ))}
        <button
          type="button"
          onClick={startCustom}
          aria-pressed={customActive}
          className={`${pillBase} ${customActive ? selected : unselected}`}
        >
          Custom...
        </button>
      </div>
      {customActive && (
        <input
          type="text"
          value={customDraft}
          onChange={e => onCustomChange(e.target.value)}
          placeholder="e.g. claude-sonnet-4-5-20250929"
          aria-label="Custom Claude Code model"
          className="w-full bg-[var(--nav-hover-bg)] border border-[var(--border-default)] rounded px-2 py-1.5 text-body coarse:text-lead coarse:min-h-11 focus:outline-none focus:border-[var(--accent-primary)]"
        />
      )}
      <p className="text-micro text-[var(--text-tertiary)]">
        Aliases map to whatever Anthropic currently points them at. Blank uses Claude Code's built-in default.
      </p>
    </div>
  );
}
