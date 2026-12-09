import { useCallback, useRef, useState } from 'react';
import { sequenceFor } from '../lib/terminal-keys';

// Shared modifier state machine + key-send helpers for the mobile terminal
// input surfaces (the accessory bar and the full in-app keyboard). Each tap of
// a modifier cycles off -> armed -> (double-tap) locked -> off. Armed modifiers
// are consumed by the next key; locked ones persist until tapped again.

export type ModState = 'off' | 'armed' | 'locked';

const DOUBLE_TAP_MS = 300;

export interface ModifierKeys {
  ctrl: ModState;
  alt: ModState;
  shift: ModState;
  tapCtrl: () => void;
  tapAlt: () => void;
  tapShift: () => void;
  /** Translate a logical key (with current modifiers applied) and send it. */
  sendKey: (key: string) => void;
  /** Send raw pre-encoded bytes (e.g. a fixed ^C); does not touch modifiers. */
  sendRaw: (bytes: string) => void;
}

export function useModifierKeys(onSend: (data: string) => void): ModifierKeys {
  const [ctrl, setCtrl] = useState<ModState>('off');
  const [alt, setAlt] = useState<ModState>('off');
  const [shift, setShift] = useState<ModState>('off');

  const lastCtrlTap = useRef(0);
  const lastAltTap = useRef(0);
  const lastShiftTap = useRef(0);

  const cycleMod = useCallback(
    (cur: ModState, lastTapRef: React.MutableRefObject<number>): ModState => {
      const now = Date.now();
      const since = now - lastTapRef.current;
      lastTapRef.current = now;
      if (cur === 'locked') return 'off';
      if (cur === 'armed' && since <= DOUBLE_TAP_MS) return 'locked';
      if (cur === 'armed') return 'off';
      return 'armed';
    },
    [],
  );

  const tapCtrl = useCallback(() => setCtrl((s) => cycleMod(s, lastCtrlTap)), [cycleMod]);
  const tapAlt = useCallback(() => setAlt((s) => cycleMod(s, lastAltTap)), [cycleMod]);
  const tapShift = useCallback(() => setShift((s) => cycleMod(s, lastShiftTap)), [cycleMod]);

  const consumeArmed = useCallback(() => {
    setCtrl((s) => (s === 'armed' ? 'off' : s));
    setAlt((s) => (s === 'armed' ? 'off' : s));
    setShift((s) => (s === 'armed' ? 'off' : s));
  }, []);

  const sendKey = useCallback(
    (key: string) => {
      const shiftOn = shift !== 'off';
      // Shift uppercases printable letters (the in-app keyboard types real
      // characters); for named keys (Tab, arrows) sequenceFor handles shift.
      let k = key;
      if (shiftOn && k.length === 1 && k >= 'a' && k <= 'z') k = k.toUpperCase();
      const bytes = sequenceFor({
        key: k,
        ctrl: ctrl !== 'off',
        alt: alt !== 'off',
        shift: shiftOn,
      });
      if (bytes !== null) onSend(bytes);
      consumeArmed();
    },
    [ctrl, alt, shift, onSend, consumeArmed],
  );

  const sendRaw = useCallback((bytes: string) => { onSend(bytes); }, [onSend]);

  return { ctrl, alt, shift, tapCtrl, tapAlt, tapShift, sendKey, sendRaw };
}
