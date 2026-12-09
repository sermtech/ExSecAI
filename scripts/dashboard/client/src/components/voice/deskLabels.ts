import type { DeskOutput, DeskStopMode } from '../../lib/api/voice';

/** Labels for the server-served desk stop modes and outputs, shared by every desk card. */
export const STOP_LABELS: Record<DeskStopMode, string> = {
  hold: 'Hold and release',
  toggle: 'Press again to stop',
  silence: 'Stop on silence',
  endword: 'Stop on end word (Endpoint phrases)',
  smartturn: 'Stop on smart turn',
};

export const OUTPUT_LABELS: Record<DeskOutput, string> = {
  paste: 'Paste at cursor',
  paste_enter: 'Paste and press Enter (Enter runs the line in a terminal)',
  composer: 'Insert into dashboard chat',
  composer_send: 'Insert into dashboard chat and send',
  agent: 'Send to the agent',
};
