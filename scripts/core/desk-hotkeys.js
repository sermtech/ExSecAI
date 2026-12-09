/**
 * desk-hotkeys.js -- the ONE key table for desk dictation (hold a key, speak,
 * release, the transcript is pasted at the cursor). Design:
 * docs/plans/2026-10-16-desk-dictation.md.
 *
 * The table is a port of Butler's `desk/actions.py` (E:/PROJECTS/butler), where
 * every rule below was measured. It lives HERE and nowhere else: the config
 * validator and the settings page read it, and the Python helper receives only
 * the resolved VK code and modifier mask, so a key name cannot mean one key in
 * the page and another on the hook.
 *
 * THREE RULES:
 * - KEYS IS THE ALLOW-LIST, and no modifier has an entry, so "hold Ctrl itself"
 *   is impossible by construction.
 * - A KEY WITH NO MODIFIER MUST BE BARE-SAFE. The hook SUPPRESSES its key
 *   system-wide, so only keys almost nothing needs may be taken bare:
 *   numpad * and /, Pause, Scroll Lock, Media Play/Pause, F13-F24. Numpad
 *   digits are NOT safe: with NumLock off the same physical keys send
 *   Insert/End/arrows. Media Play/Pause is bare-safe because it is the
 *   HEADSET button (docs/plans/2026-10-21-headset-button.md): RDP forwards the
 *   EarPods middle button as VK_MEDIA_PLAY_PAUSE, measured with a real DOWN and
 *   UP, and the owner chose "while the headset is on, the button dictates".
 * - `numpad_enter` IS ABSENT ON PURPOSE: its VK is VK_RETURN, the same as the
 *   main Enter, and the hook matches on VK -- binding it would swallow Enter.
 */

/** Modifier bits, the mask the helper's hook compares (Butler's values). */
export const MODIFIERS = Object.freeze({ ctrl: 1, alt: 2, shift: 4, win: 8 });
/** Canonical order: a chord is stored in it, so two spellings cannot coexist. */
export const MODIFIER_ORDER = Object.freeze(['ctrl', 'alt', 'shift', 'win']);

function buildKeys() {
  /** @type {Array<{name: string, vk: number, label: string, bareSafe: boolean}>} */
  const out = [];
  /** @type {(name: string, vk: number, label: string, bareSafe?: boolean) => void} */
  const add = (name, vk, label, bareSafe = false) => { out.push({ name, vk, label, bareSafe }); };

  add('numpad_multiply', 0x6a, 'Numpad *', true);
  add('numpad_divide', 0x6f, 'Numpad /', true);
  add('pause', 0x13, 'Pause', true);
  add('scroll_lock', 0x91, 'Scroll Lock', true);
  add('media_play_pause', 0xb3, 'Media Play/Pause', true);
  for (let n = 13; n <= 24; n++) add(`f${n}`, 0x6f + n, `F${n}`, true);
  for (let n = 1; n <= 12; n++) add(`f${n}`, 0x6f + n, `F${n}`);
  add('space', 0x20, 'Space');
  for (let i = 0; i < 26; i++) {
    const ch = String.fromCharCode(97 + i);
    add(ch, 0x41 + i, ch.toUpperCase());
  }
  for (let d = 0; d <= 9; d++) add(String(d), 0x30 + d, String(d));
  for (let d = 0; d <= 9; d++) add(`numpad${d}`, 0x60 + d, `Numpad ${d}`);
  add('numpad_add', 0x6b, 'Numpad +');
  add('numpad_subtract', 0x6d, 'Numpad -');
  add('numpad_decimal', 0x6e, 'Numpad .');
  add('insert', 0x2d, 'Insert');
  add('delete', 0x2e, 'Delete');
  add('home', 0x24, 'Home');
  add('end', 0x23, 'End');
  add('page_up', 0x21, 'Page Up');
  add('page_down', 0x22, 'Page Down');
  add('up', 0x26, 'Up');
  add('down', 0x28, 'Down');
  add('left', 0x25, 'Left');
  add('right', 0x27, 'Right');
  add('backquote', 0xc0, '`');
  add('minus', 0xbd, '-');
  add('equal', 0xbb, '=');
  add('bracket_left', 0xdb, '[');
  add('bracket_right', 0xdd, ']');
  add('backslash', 0xdc, '\\');
  add('semicolon', 0xba, ';');
  add('quote', 0xde, "'");
  add('comma', 0xbc, ',');
  add('period', 0xbe, '.');
  add('slash', 0xbf, '/');
  return Object.freeze(out.map((k) => Object.freeze(k)));
}

/** Every bindable key, bare-safe ones first (the order the settings page lists). */
export const HOTKEY_KEYS = buildKeys();
const BY_NAME = new Map(HOTKEY_KEYS.map((k) => [k.name, k]));

export const DEFAULT_DESK_HOTKEY = 'numpad_multiply';
/**
 * The desk CHAT key's default (docs/plans/2026-10-21-desk-chat-hotkey.md): the
 * same physical key as dictation under Ctrl, so bare Numpad * still pastes.
 * Stored canonical, so it is spelled the way parseHotkey writes it.
 */
export const DEFAULT_DESK_CHAT_HOTKEY = 'ctrl+numpad_multiply';
/**
 * The headset binding's key. Fixed, not a setting: it is whatever the headset
 * sends, and voice-config refuses `hotkey` on it while `desk.headsetEnabled`.
 */
export const HEADSET_HOTKEY = 'media_play_pause';

/**
 * Parse and validate a chord. THE ONLY DOOR: the config validator calls it on
 * save and the service calls it again before arming, so a hand-edited
 * voice.json cannot bind bare Enter either.
 * @param {unknown} value - e.g. 'numpad_multiply', 'ctrl+space'
 * @returns {{ canonical: string, key: string, vk: number, mods: number, label: string }}
 */
export function parseHotkey(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('hotkey must be a non-empty string such as "numpad_multiply" or "ctrl+space"');
  }
  const parts = value.trim().toLowerCase().split('+').map((p) => p.trim());
  const keyName = parts.pop();
  const key = BY_NAME.get(keyName);
  if (!key) {
    throw new Error(`hotkey key "${keyName}" is not one of the bindable keys`);
  }
  let mods = 0;
  for (const m of parts) {
    if (!(m in MODIFIERS)) throw new Error(`hotkey modifier "${m}" must be one of: ${MODIFIER_ORDER.join(', ')}`);
    if (mods & MODIFIERS[m]) throw new Error(`hotkey names the modifier "${m}" twice`);
    mods |= MODIFIERS[m];
  }
  if (mods === 0 && !key.bareSafe) {
    const safe = HOTKEY_KEYS.filter((k) => k.bareSafe).map((k) => k.name).join(', ');
    throw new Error(`"${key.name}" needs a modifier: held alone it would stop typing that key in every app. Keys allowed alone: ${safe}`);
  }
  const modNames = MODIFIER_ORDER.filter((m) => mods & MODIFIERS[m]);
  return {
    canonical: [...modNames, key.name].join('+'),
    key: key.name,
    vk: key.vk,
    mods,
    label: [...modNames.map((m) => m[0].toUpperCase() + m.slice(1)), key.label].join('+'),
  };
}
