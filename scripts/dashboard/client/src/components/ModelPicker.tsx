import { useState, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Search, X, ChevronRight } from 'lucide-react';
import type { ModelInfo } from '../lib/types';
import {
  placeDropdown, PREFERRED_WIDTH, PREFERRED_MAX_HEIGHT, type DropdownPlacement,
} from './modelPickerPlacement';

function modelSpec(m: ModelInfo): string {
  return `${m.provider}/${m.id}`;
}

function formatCost(cost?: ModelInfo['cost']): string {
  if (!cost) return '';
  return `$${cost.input}/$${cost.output}`;
}

function formatCtx(ctx?: number): string {
  if (!ctx) return '';
  if (ctx >= 1_000_000) return `${(ctx / 1_000_000).toFixed(1)}M`;
  if (ctx >= 1_000) return `${Math.round(ctx / 1_000)}k`;
  return String(ctx);
}

export interface ModelPickerProps {
  value: string | null;
  onChange: (spec: string | null) => void;
  models: ModelInfo[];
  label?: string;
  placeholder?: string;
  compact?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  /**
   * The model `value: null` actually resolves to, so the no-pin state can NAME it
   * instead of only saying "Default". Without it a successful reset and a
   * silently failed one look identical.
   *
   * Pass it ONLY where it is true. A surface whose default resolves somewhere
   * else (the workspace agent resolves against its own directory, not the
   * Settings page) must leave this undefined rather than assert a model it does
   * not actually fall back to.
   */
  defaultSpec?: string | null;
  /**
   * Draw the search box and the list IN PLACE, with no trigger and no
   * popover -- for a phone sheet, whose content the list then is (CHAT-13).
   * A popover over a sheet was a second floating layer with its own scroll.
   */
  inline?: boolean;
}

export default function ModelPicker({
  value,
  onChange,
  models,
  label,
  placeholder = 'Use global default',
  compact = false,
  disabled = false,
  fullWidth = false,
  defaultSpec,
  inline = false,
}: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [expandedProviders, setExpandedProviders] = useState<Set<string>>(new Set());
  const [place, setPlace] = useState<DropdownPlacement>({
    top: 0, left: 0, width: PREFERRED_WIDTH, maxHeight: PREFERRED_MAX_HEIGHT,
  });
  const triggerRef = useRef<HTMLButtonElement>(null);

  const selectedModel = useMemo(
    () => value ? models.find(m => modelSpec(m) === value) : null,
    [value, models]
  );

  const filteredModels = useMemo(() => {
    if (!search) return models;
    const q = search.toLowerCase();
    return models.filter(m =>
      m.name.toLowerCase().includes(q) ||
      m.id.toLowerCase().includes(q) ||
      m.provider.toLowerCase().includes(q)
    );
  }, [models, search]);

  const providerGroups = useMemo(() => {
    const map = new Map<string, ModelInfo[]>();
    for (const m of filteredModels) {
      if (!map.has(m.provider)) map.set(m.provider, []);
      map.get(m.provider)!.push(m);
    }
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [filteredModels]);

  function toggleProvider(p: string) {
    setExpandedProviders(prev => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p); else next.add(p);
      return next;
    });
  }

  function selectModel(spec: string | null) {
    onChange(spec);
    setOpen(false);
    setSearch('');
  }

  function handleToggle() {
    if (!open && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      setPlace(placeDropdown(rect, { width: window.innerWidth, height: window.innerHeight }));
    }
    setOpen(o => !o);
  }

  function handleClose() {
    setOpen(false);
    setSearch('');
  }

  // Escape closes the list and hands the caret back to the trigger (CHAT-06:
  // the caret sits in the search box, and nothing listened there). Both stops,
  // as in DropdownMenu: the native one keeps the key from the window-level
  // Escape handlers of whatever is behind (a sheet, the chat panel's panes).
  function onPanelKeyDown(e: React.KeyboardEvent) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    e.nativeEvent.stopPropagation();
    handleClose();
    triggerRef.current?.focus();
  }

  // The "no pin" label, said once and shown in both places it appears -- the
  // closed trigger and the row inside the open list are the same state seen
  // twice, so they must not be able to drift apart.
  //
  // It NAMES the model when the caller knows it, falling back to the raw spec
  // when the catalog does not carry it -- still more use than the word
  // "Default", and inventing a name would be worse than either.
  const noPinLabel = useMemo(() => {
    if (!defaultSpec) return placeholder;
    const name = models.find(m => modelSpec(m) === defaultSpec)?.name ?? defaultSpec;
    return `${placeholder}: ${name}`;
  }, [defaultSpec, models, placeholder]);

  const triggerLabel = selectedModel
    ? (compact ? (selectedModel.name.length > 20 ? selectedModel.id.slice(0, 18) + '..' : selectedModel.name) : `${selectedModel.provider}/${selectedModel.name}`)
    : noPinLabel;

  const listBody = (
    <>
      {/* Search + Clear */}
      <div className="flex items-center gap-2 p-2 border-b border-line shrink-0">
        <Search className="w-3.5 h-3.5 text-fg-muted flex-shrink-0" />
        <input
          autoFocus={!inline}
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Search models..."
          aria-label="Search models"
          className="flex-1 bg-transparent text-xs coarse:text-lead text-fg placeholder-fg-muted outline-none"
        />
        {value && (
          <button
            onClick={() => selectModel(null)}
            className="text-fg-muted hover:text-fg p-0.5 active:opacity-70 coarse:min-w-11 coarse:min-h-11 coarse:inline-flex coarse:items-center coarse:justify-center"
            title="Clear selection"
            aria-label="Clear selection"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* The cap is the PLACEMENT's, not a fixed `max-h-72`: the panel
          only gets the height the viewport actually had, and the list
          takes whatever is left under the search row. */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        {/* Global default row */}
        <button
          onClick={() => selectModel(null)}
          className={`w-full text-left px-3 py-1.5 coarse:min-h-11 text-xs hover:bg-[var(--nav-hover-bg)] transition-colors active:scale-[0.97] ${!value ? 'text-fg font-medium bg-surface-2' : 'text-fg-muted'}`}
        >
          {noPinLabel}
        </button>

        {/* Provider groups */}
        {providerGroups.length === 0 ? (
          <div className="px-3 py-4 text-xs text-fg-muted text-center">
            {search ? 'No models match your search.' : 'No models with auth configured.'}
          </div>
        ) : (
          providerGroups.map(([provider, provModels], idx) => {
            const isExpanded = expandedProviders.has(provider) || !!search || providerGroups.length === 1 || idx === 0;
            return (
              <div key={provider}>
                <button
                  onClick={() => !search && toggleProvider(provider)}
                  className="w-full text-left px-3 py-1 coarse:min-h-11 text-mini font-medium text-fg-muted hover:bg-[var(--nav-hover-bg)] active:scale-[0.97] transition-transform duration-100 flex items-center justify-between"
                >
                  <span>{provider} <span className="font-normal">({provModels.length})</span></span>
                  {!search && <ChevronRight className={`w-3 h-3 transition-transform ${isExpanded ? 'rotate-90' : ''}`} />}
                </button>
                {isExpanded && provModels.map(m => {
                  const spec = modelSpec(m);
                  const selected = value === spec;
                  return (
                    <button
                      key={spec}
                      onClick={() => selectModel(spec)}
                      className={`w-full text-left px-5 py-1 coarse:min-h-11 text-xs hover:bg-[var(--nav-hover-bg)] transition-colors active:scale-[0.97] flex items-center justify-between gap-2 ${selected ? 'bg-surface-2 text-fg font-medium' : 'text-fg-2'}`}
                    >
                      <span className="truncate">{m.name}</span>
                      <span className="text-micro text-fg-muted flex-shrink-0">
                        {formatCtx(m.contextWindow)}{m.cost ? ` ${formatCost(m.cost)}` : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            );
          })
        )}
      </div>
    </>
  );

  if (inline) {
    return (
      <div className="flex flex-col min-h-0 rounded-lg border border-line bg-bg overflow-hidden">
        {listBody}
      </div>
    );
  }

  return (
    <div className={`relative${fullWidth ? ' w-full' : ''}`}>
      {label && <div className="text-xs text-fg-muted mb-1">{label}</div>}
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={handleToggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`relative before:absolute before:content-[''] before:-inset-px coarse:min-h-11 flex items-center gap-1.5 rounded border border-line bg-surface text-fg-2 hover:border-line transition-colors active:scale-[0.97] ${compact ? 'h-7 px-2 text-xs' : 'h-8 px-3 text-body'} ${fullWidth ? 'w-full justify-between' : ''} ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'} ${value ? 'text-fg' : 'text-fg-muted'}`}
      >
        <span className={`truncate ${fullWidth ? 'flex-1 min-w-0' : 'max-w-[180px]'}`}>{triggerLabel}</span>
        <ChevronDown className={`w-3 h-3 flex-shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {/* BOTH layers carry the portal marker, and both need it. This list lives
          in document.body, so to any ancestor doing a `contains()` click-outside
          test it looks like a click somewhere else entirely -- which is exactly
          what made the council's model picker unusable with a mouse: the
          mousedown dismissed the popover around it and unmounted the option
          before its click could fire. The backdrop is marked too, so dismissing
          this list does not also close whatever opened it. */}
      {open && createPortal(
        <>
          {/* It covers the trigger too, so a second press on the trigger lands
              here and closes the list: the trigger toggles. */}
          <div className="fixed inset-0 z-[9998]" data-popover-portal="" data-model-picker-backdrop="" onClick={handleClose} />
          <div
            data-popover-portal=""
            onKeyDown={onPanelKeyDown}
            className="fixed z-[9999] flex flex-col rounded-lg border border-line bg-bg shadow-xl overflow-hidden"
            style={{
              top: place.top, bottom: place.bottom, left: place.left,
              width: place.width, maxHeight: place.maxHeight,
            }}
          >
            {listBody}
          </div>
        </>,
        document.body
      )}
    </div>
  );
}
