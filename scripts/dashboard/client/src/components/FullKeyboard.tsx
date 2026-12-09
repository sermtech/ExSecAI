import { useState } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { useModifierKeys, type ModState } from '../hooks/useModifierKeys';

// Full in-app keyboard (design "E"). A complete software keyboard the app
// renders itself -- QWERTY + numbers + a symbols layer, with the terminal keys
// (/, |, esc, tab, arrows, ^C) built in. Used when the phone's native keyboard
// hides keys or won't focus the terminal. Sends bytes through the same
// sequenceFor pipeline as the accessory bar via useModifierKeys.
//
// Glyph labels are written as \uXXXX escapes (ASCII source) to stay
// Windows-safe, matching the convention in MobileAccessoryBar.

interface FullKeyboardProps {
  onSend: (data: string) => void;
  /** Close the in-app keyboard (caller returns to the native-keyboard flow). */
  onClose: () => void;
}

const MONO = "'JetBrains Mono', 'Cascadia Code', 'Consolas', monospace";

const NUM_ROW = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
const ALPHA_ROWS = [
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
  ['z', 'x', 'c', 'v', 'b', 'n', 'm'],
];
const SYMBOL_ROWS = [
  ['!', '@', '#', '$', '%', '^', '&', '*', '(', ')'],
  ['`', '_', '=', '+', '{', '}', '[', ']', '\\', '?'],
  [':', ';', '"', "'", '<', '>', ',', '.'],
];

const frow: React.CSSProperties = { display: 'flex', gap: 5, margin: '5px 4px' };

const fk: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  height: 36,
  borderRadius: 7,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontFamily: MONO,
  fontSize: 15,
  lineHeight: 1,
  color: 'var(--text-primary)',
  background: 'var(--surface-strong)',
  border: '1px solid transparent',
  cursor: 'pointer',
  userSelect: 'none',
  WebkitUserSelect: 'none',
  WebkitTouchCallout: 'none',
  touchAction: 'manipulation',
  boxSizing: 'border-box',
};

// Calm keys (2026-10-27): theme tokens only, one accent fill (return, the
// keyboard's primary action). '/' is weighted rather than filled; ^C carries the
// error colour as ink, not as a red slab.
const fkTerm: React.CSSProperties = { ...fk, background: 'var(--bg-tertiary)', color: 'var(--text-secondary)', fontSize: 13 };
const fkAccent: React.CSSProperties = { ...fkTerm, color: 'var(--text-primary)', fontSize: 16, fontWeight: 700 };
const fkDanger: React.CSSProperties = { ...fkTerm, color: 'var(--status-error)', fontSize: 12, fontWeight: 600 };
const fkFn: React.CSSProperties = { ...fk, flex: 1.5, fontFamily: 'inherit', fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', background: 'var(--bg-tertiary)' };
const fkSpace: React.CSSProperties = { ...fk, flex: 4 };
const fkReturn: React.CSSProperties = { ...fkFn, background: 'var(--accent-primary)', color: 'var(--on-accent)', fontWeight: 700 };

// Modifier (Ctrl/Shift) state is carried by shape as well as colour: armed =
// outlined in the accent, locked = inverted (the foreground fill).
function activeFn(base: React.CSSProperties, state: ModState): React.CSSProperties {
  if (state === 'locked') return { ...base, background: 'var(--text-primary)', color: 'var(--bg-primary)' };
  if (state === 'armed') return { ...base, color: 'var(--accent-primary)', border: '1px solid var(--accent-primary)' };
  return base;
}

interface CapProps {
  label: ReactNode;
  style: React.CSSProperties;
  onTap: () => void;
  title?: string;
}

function Cap({ label, style, onTap, title }: CapProps) {
  return (
    <button
      type="button"
      title={title}
      style={style}
      className="active:scale-[0.97] transition-transform duration-100"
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

export default function FullKeyboard({ onSend, onClose }: FullKeyboardProps) {
  const { ctrl, shift, tapCtrl, tapShift, sendKey, sendRaw } = useModifierKeys(onSend);
  const [layer, setLayer] = useState<'letters' | 'symbols'>('letters');

  const up = shift !== 'off';
  const disp = (ch: string) => (up && ch.length === 1 && ch >= 'a' && ch <= 'z' ? ch.toUpperCase() : ch);

  return (
    <div style={{ flexShrink: 0 }} onContextMenu={(e) => e.preventDefault()}>
      {/* Header: label + hide (returns to the phone keyboard). */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '5px 9px',
          borderBottom: '1px solid var(--border-default)',
        }}
      >
        <span style={{ flex: 1, fontSize: 12, color: 'var(--text-muted)' }}>
          {'Full keyboard -- every key incl. '}
          <b style={{ color: 'var(--text-primary)', fontFamily: MONO }}>/</b>
          {' built in'}
        </span>
        <Cap
          label={'\u2304 Hide'}
          title="Hide -- use the phone keyboard"
          style={{ ...fkFn, flex: 'none', height: 26, padding: '0 11px', fontSize: 11 }}
          onTap={onClose}
        />
      </div>

      {/* Terminal row: always-present CLI keys. */}
      <div style={frow}>
        <Cap label={'\u238b'} title="Esc" style={fkTerm} onTap={() => sendKey('Escape')} />
        <Cap label={'\u21e5'} title="Tab" style={fkTerm} onTap={() => sendKey('Tab')} />
        <Cap label="/" style={fkAccent} onTap={() => sendKey('/')} />
        <Cap label="|" style={fkTerm} onTap={() => sendKey('|')} />
        <Cap label="-" style={fkTerm} onTap={() => sendKey('-')} />
        <Cap label="~" style={fkTerm} onTap={() => sendKey('~')} />
        <Cap label={'\u2190'} title="Left" style={fkTerm} onTap={() => sendKey('ArrowLeft')} />
        <Cap label={'\u2191'} title="Up" style={fkTerm} onTap={() => sendKey('ArrowUp')} />
        <Cap label={'\u2193'} title="Down" style={fkTerm} onTap={() => sendKey('ArrowDown')} />
        <Cap label={'\u2192'} title="Right" style={fkTerm} onTap={() => sendKey('ArrowRight')} />
        <Cap label="^C" title="Ctrl-C" style={fkDanger} onTap={() => sendRaw('\x03')} />
      </div>

      {layer === 'letters' ? (
        <>
          <div style={frow}>{NUM_ROW.map((c) => <Cap key={c} label={c} style={fk} onTap={() => sendKey(c)} />)}</div>
          <div style={frow}>{ALPHA_ROWS[0].map((c) => <Cap key={c} label={disp(c)} style={fk} onTap={() => sendKey(c)} />)}</div>
          <div style={frow}>{ALPHA_ROWS[1].map((c) => <Cap key={c} label={disp(c)} style={fk} onTap={() => sendKey(c)} />)}</div>
          <div style={frow}>
            <Cap label={'\u21e7'} title="Shift" style={activeFn(fkFn, shift)} onTap={tapShift} />
            {ALPHA_ROWS[2].map((c) => <Cap key={c} label={disp(c)} style={fk} onTap={() => sendKey(c)} />)}
            <Cap label={'\u232b'} title="Backspace" style={fkFn} onTap={() => sendKey('Backspace')} />
          </div>
        </>
      ) : (
        <>
          <div style={frow}>{SYMBOL_ROWS[0].map((c) => <Cap key={c} label={c} style={fk} onTap={() => sendKey(c)} />)}</div>
          <div style={frow}>{SYMBOL_ROWS[1].map((c) => <Cap key={c} label={c} style={fk} onTap={() => sendKey(c)} />)}</div>
          <div style={frow}>
            {SYMBOL_ROWS[2].map((c) => <Cap key={c} label={c} style={fk} onTap={() => sendKey(c)} />)}
            <Cap label={'\u232b'} title="Backspace" style={fkFn} onTap={() => sendKey('Backspace')} />
          </div>
        </>
      )}

      {/* Bottom row: layer toggle, Ctrl, space, return. */}
      <div style={{ ...frow, marginBottom: 7 }}>
        <Cap
          label={layer === 'letters' ? '123' : 'ABC'}
          title="Toggle symbols"
          style={fkFn}
          onTap={() => setLayer((l) => (l === 'letters' ? 'symbols' : 'letters'))}
        />
        <Cap label="Ctrl" style={activeFn(fkFn, ctrl)} onTap={tapCtrl} />
        <Cap label="space" style={fkSpace} onTap={() => sendKey(' ')} />
        <Cap label="return" style={fkReturn} onTap={() => sendKey('Enter')} />
      </div>
    </div>
  );
}
