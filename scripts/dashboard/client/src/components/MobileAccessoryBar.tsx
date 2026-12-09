import { useState } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { ActionSheet } from './ActionSheet';
import FullKeyboard from './FullKeyboard';
import { FKEY_BYTES } from '../lib/terminal-keys';
import { useModifierKeys, type ModState } from '../hooks/useModifierKeys';

// Mobile accessory bar (calm keybar, 2026-10-27; was design "A"). ONE
// horizontally scrolling row of 44px keys -- the prototype's `.keybar`: the
// keyboard toggle, Esc, Tab and '/' lead (so '/' is still one tap, no scroll),
// then the modifiers, the four arrows, the CLI characters, the Ctrl-shortcuts,
// Home/End/PgUp/PgDn and Fn. Every key of the old two-row bar is here and sends
// exactly what it sent; only the arrangement changed (the 3x2 D-pad became four
// keys, because its 18px cells could not be 44px touch targets). A keyboard
// toggle opens the full in-app keyboard ("E") for when the native keyboard
// hides keys or won't focus the terminal.

interface MobileAccessoryBarProps {
  onSend: (data: string) => void;
}

const MONO = "'JetBrains Mono', 'Cascadia Code', 'Consolas', monospace";

// Theme tokens only: the bar is the app's surface, each key one step stronger.
const keyBase: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flex: '0 0 auto',
  height: 44,
  minWidth: 44,
  padding: '0 8px',
  borderRadius: 8,
  fontFamily: MONO,
  fontSize: 13,
  lineHeight: 1,
  background: 'var(--surface-strong)',
  color: 'var(--text-primary)',
  border: '1px solid transparent',
  userSelect: 'none',
  WebkitUserSelect: 'none',
  WebkitTouchCallout: 'none',
  touchAction: 'manipulation',
  cursor: 'pointer',
  boxSizing: 'border-box',
};

const iconKey: React.CSSProperties = { ...keyBase, fontSize: 15 };

// '/' -- the most-used key for slash commands -- leads the row and is weighted,
// not filled: the calm rule keeps accent fills for a screen's one primary action.
const primeKey: React.CSSProperties = { ...keyBase, fontSize: 16, fontWeight: 700 };

// Ctrl-shortcut keys (^C, ^D, ...) read quieter than the characters.
const quickKey: React.CSSProperties = { ...keyBase, color: 'var(--text-secondary)' };

// A modifier's state is carried by shape as well as colour: armed = outlined in
// the accent, locked = inverted (the foreground fill). aria-pressed names both.
function modChipStyle(state: ModState): React.CSSProperties {
  const base: React.CSSProperties = { ...keyBase, fontFamily: 'inherit', fontWeight: 600 };
  if (state === 'locked') {
    return { ...base, background: 'var(--text-primary)', color: 'var(--bg-primary)' };
  }
  if (state === 'armed') {
    return { ...base, color: 'var(--accent-primary)', border: '1px solid var(--accent-primary)' };
  }
  return base;
}

interface KeyBtnProps {
  label: ReactNode;
  style?: React.CSSProperties;
  onTap: () => void;
  title?: string;
}

function KeyBtn({ label, style, onTap, title }: KeyBtnProps) {
  return (
    <button
      type="button"
      title={title}
      className="active:opacity-70"
      style={style ?? keyBase}
      onPointerDown={(e: ReactPointerEvent<HTMLButtonElement>) => {
        e.preventDefault();
        onTap();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {label}
    </button>
  );
}

interface ModChipProps {
  label: string;
  state: ModState;
  onTap: () => void;
}

function ModChip({ label, state, onTap }: ModChipProps) {
  return (
    <button
      type="button"
      className="active:opacity-70"
      style={modChipStyle(state)}
      onPointerDown={(e) => {
        e.preventDefault();
        onTap();
      }}
      onContextMenu={(e) => e.preventDefault()}
      aria-pressed={state !== 'off'}
    >
      {label}
    </button>
  );
}

// Row contents: CLI characters ('/' is pulled to the front of the row), then Ctrl-shortcuts.
const SYMBOL_KEYS = ['/', '-', '~', '|', '.', '*', '=', '$', '"', '`', '<', '>', '{', '}', '[', ']', '\\'];
const SHORTCUT_KEYS: Array<{ label: string; bytes: string }> = [
  { label: '^C', bytes: '\x03' },
  { label: '^D', bytes: '\x04' },
  { label: '^L', bytes: '\x0c' },
  { label: '^Z', bytes: '\x1a' },
  { label: '^A', bytes: '\x01' },
  { label: '^E', bytes: '\x05' },
  { label: '^R', bytes: '\x12' },
  { label: '^W', bytes: '\x17' },
];

export default function MobileAccessoryBar({ onSend }: MobileAccessoryBarProps) {
  const { ctrl, alt, shift, tapCtrl, tapAlt, tapShift, sendKey, sendRaw } = useModifierKeys(onSend);
  const [fnOpen, setFnOpen] = useState(false);
  const [kbdOpen, setKbdOpen] = useState(false);

  // Opening the in-app keyboard dismisses the native keyboard (which would
  // otherwise stay up from a prior terminal tap and double-stack).
  const openKeyboard = () => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    setKbdOpen(true);
  };

  // One row that scrolls sideways: 44px keys cannot all fit a phone's width.
  // The leading keys (keyboard, Esc, Tab, '/', the modifiers) are on screen at
  // 375px without scrolling.
  const rowStyle: React.CSSProperties = {
    display: 'flex',
    gap: 6,
    padding: '6px 8px',
    alignItems: 'center',
    overflowX: 'auto',
    overflowY: 'hidden',
    scrollbarWidth: 'none',
    WebkitOverflowScrolling: 'touch',
  };

  const sep: React.CSSProperties = {
    flex: 'none',
    width: 1,
    height: 24,
    background: 'var(--border-default)',
    margin: '0 2px',
  };

  return (
    <div
      style={{
        flexShrink: 0,
        background: 'var(--bg-secondary)',
        borderTop: '1px solid var(--border-default)',
        paddingBottom: 'env(safe-area-inset-bottom)',
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {kbdOpen ? (
        <FullKeyboard onSend={onSend} onClose={() => setKbdOpen(false)} />
      ) : (
        <div style={rowStyle} data-testid="accessory-keybar">
          <KeyBtn label={'⌨'} title="Show full keyboard" style={iconKey} onTap={openKeyboard} />
          <KeyBtn label="Esc" title="Esc" style={keyBase} onTap={() => sendKey('Escape')} />
          <KeyBtn label="Tab" title="Tab" style={keyBase} onTap={() => sendKey('Tab')} />
          <KeyBtn label="/" style={primeKey} onTap={() => sendKey('/')} />
          <ModChip label="Ctrl" state={ctrl} onTap={tapCtrl} />
          <ModChip label="Alt" state={alt} onTap={tapAlt} />
          <ModChip label="Shift" state={shift} onTap={tapShift} />
          <KeyBtn label={'↑'} title="Up" style={iconKey} onTap={() => sendKey('ArrowUp')} />
          <KeyBtn label={'↓'} title="Down" style={iconKey} onTap={() => sendKey('ArrowDown')} />
          <KeyBtn label={'←'} title="Left" style={iconKey} onTap={() => sendKey('ArrowLeft')} />
          <KeyBtn label={'→'} title="Right" style={iconKey} onTap={() => sendKey('ArrowRight')} />
          <span style={sep} />
          {SYMBOL_KEYS.filter((ch) => ch !== '/').map((ch) => (
            <KeyBtn key={ch} label={ch} style={keyBase} onTap={() => sendKey(ch)} />
          ))}
          <span style={sep} />
          {SHORTCUT_KEYS.map((qa) => (
            <KeyBtn key={qa.label} label={qa.label} style={quickKey} onTap={() => sendRaw(qa.bytes)} />
          ))}
          <span style={sep} />
          <KeyBtn label={'⇱'} title="Home" style={iconKey} onTap={() => sendKey('Home')} />
          <KeyBtn label={'⇲'} title="End" style={iconKey} onTap={() => sendKey('End')} />
          <KeyBtn label={'⇞'} title="Page Up" style={iconKey} onTap={() => sendKey('PageUp')} />
          <KeyBtn label={'⇟'} title="Page Down" style={iconKey} onTap={() => sendKey('PageDown')} />
          <KeyBtn label="Fn" title="Function keys" style={{ ...keyBase, fontFamily: 'inherit', fontWeight: 600 }} onTap={() => setFnOpen(true)} />
        </div>
      )}

      <ActionSheet open={fnOpen} onClose={() => setFnOpen(false)} title="Function keys">
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
            gap: 8,
            padding: 16,
          }}
        >
          {(Object.keys(FKEY_BYTES) as Array<keyof typeof FKEY_BYTES>).map((fk) => (
            <button
              key={fk}
              type="button"
              style={{ ...keyBase, width: '100%' }}
              onPointerDown={(e) => {
                e.preventDefault();
                sendKey(fk);
                setFnOpen(false);
              }}
              onContextMenu={(e) => e.preventDefault()}
            >
              {fk}
            </button>
          ))}
        </div>
      </ActionSheet>
    </div>
  );
}
