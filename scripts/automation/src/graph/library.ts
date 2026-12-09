/**
 * The shared CODE LIBRARY: named functions of proven behaviour that a canvas-built
 * automation drops in as a `code` node (`nodes/types/code.ts`) and a hand-written
 * `bodies.ts` imports directly.
 *
 * THE OWNER'S RULING IS KEEP AND REUSE. A function lands here by being MOVED out
 * of the template that proved it, never copied, so the template and the canvas
 * run the same lines. Each entry is seeded from `priority-inbox`.
 *
 * HERE, IN `graph/`, FOR THE REASON `authoring.ts` IS: `new-automation.js` rewrites
 * exactly `from '../graph/*.ts'` to `from './engine.ts'`, and the generated engine
 * shim (`scripts/supervisor/automation-module.js#ensureAutomationScaffold`)
 * re-exports this file, so a data-root automation can import it too.
 *
 * A function DECLARES the outward actions it performs (`uses`); the `code` node
 * derives its actions from that, so the host still refuses anything undeclared.
 * `run` receives the run's capabilities, already bounded by the effective `uses`.
 */

import type { SettingSpec } from '../nodes/node-type.ts';
import { dataOf, rowsOf, textOf, truncate } from './authoring.ts';
import type { Ctx } from './contracts.ts';
import type { AutomationCapabilities } from './define.ts';

export interface LibraryFunction {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  /** The catalog group the canvas files the node under. */
  readonly group: 'read' | 'logic' | 'think' | 'act' | 'report';
  /** Outward actions performed, as `uses` entries (`google:gmail-read`). */
  readonly uses: readonly string[];
  /** Every key `config` may hold. Values arrive resolved from `{{ }}` templates. */
  readonly settings: Readonly<Record<string, SettingSpec>>;
  /** What a freshly added node holds, every required setting present. */
  readonly starter: Readonly<Record<string, unknown>>;
  run(ctx: Ctx, caps: AutomationCapabilities, config: Readonly<Record<string, unknown>>): Promise<unknown>;
}

/** A setting that must be a whole number >= `min`; a numeric string (a resolved template) counts. */
function numberSetting(config: Readonly<Record<string, unknown>>, key: string, fn: string, min: number): number {
  const raw = config[key];
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min) {
    throw new Error(`code "${fn}" setting "${key}" must be a whole number of at least ${min}, got ${JSON.stringify(raw)}`);
  }
  return n;
}

function textSetting(config: Readonly<Record<string, unknown>>, key: string, fn: string): string {
  const raw = config[key];
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error(`code "${fn}" setting "${key}" must be non-empty text, got ${JSON.stringify(raw)}`);
  }
  return raw;
}

/* ---------------------------------------------------------------------------
 * sent-mail-samples -- HOW HE WRITES TO THIS PERSON.
 * ------------------------------------------------------------------------ */

export interface SentSamplesInput {
  readonly account: string;
  /** The bare address he wrote to. */
  readonly to: string;
  readonly max: number;
  readonly chars: number;
}

/**
 * Up to `max` of the account's own sent mail to one address, read IN FULL and cut
 * at `chars`. Snippets are too thin to carry a voice, which is why this reads each
 * message (`google:gmail-read`) after the search. Empty bodies are dropped.
 */
export async function sentMailSamples(
  google: AutomationCapabilities['google'],
  { account, to, max, chars }: SentSamplesInput,
): Promise<string[]> {
  const samples: string[] = [];
  const out = await google('gmail-search', [
    '--account', account,
    '--query', `from:me to:${to}`,
    '--max-results', String(max),
  ]);
  for (const row of rowsOf(out, 'messages').slice(0, max)) {
    const one = await google('gmail-read', ['--account', account, '--message-id', textOf(row, 'id')]);
    const body = textOf(dataOf(one), 'body');
    if (body.length > 0) samples.push(truncate(body, chars));
  }
  return samples;
}

const sentMailSamplesFn: LibraryFunction = {
  name: 'sent-mail-samples',
  label: 'Sent-mail voice samples',
  description: 'Read up to N of the mailbox\'s sent messages to one address and return their bodies, trimmed. Shows a drafting prompt how he writes to this person.',
  group: 'read',
  uses: ['google:gmail-search', 'google:gmail-read'],
  settings: {
    to: { kind: 'template', required: true, label: 'Recipient address', description: 'The bare address he wrote to, e.g. {{ item.from | email }}.' },
    max: { kind: 'number', required: true, label: 'How many messages', description: 'At most this many sent messages are read.' },
    chars: { kind: 'number', required: true, label: 'Characters per message', description: 'Each body is cut here and marked as truncated.' },
  },
  starter: { to: '', max: 4, chars: 2000 },
  async run(_ctx, caps, config) {
    if (!caps.account) {
      throw new Error('code "sent-mail-samples" needs the automation\'s account (Automation Account:) to name the mailbox');
    }
    return sentMailSamples(caps.google, {
      account: caps.account,
      to: textSetting(config, 'to', 'sent-mail-samples'),
      max: numberSetting(config, 'max', 'sent-mail-samples', 1),
      chars: numberSetting(config, 'chars', 'sent-mail-samples', 1),
    });
  },
};

/* ---------------------------------------------------------------------------
 * event-window -- start + minutes, on any host.
 * ------------------------------------------------------------------------ */

export interface EventWindow {
  /** Naive wall clock, `YYYY-MM-DDTHH:MM:SS`. */
  readonly start: string;
  readonly end: string;
  readonly timezone: string;
}

/**
 * `YYYY-MM-DDTHH:MM[:SS]` plus N minutes, as WALL CLOCK, on any host.
 *
 * THE ARITHMETIC IS DONE IN UTC SPACE ON PURPOSE, and never in the process's own
 * zone. `calendar-create` is handed two NAIVE wall-clock strings plus a separate
 * `--timezone`, and Google resolves each one using that zone -- so the only job
 * here is to add minutes to a wall clock, which must not depend on where the
 * server happens to be sitting.
 *
 * Going through a local `new Date('2026-03-08T01:30:00')` did depend on it, and
 * silently: measured on 2026-09-16, the same call returned `04:00` on this
 * machine (America/New_York) and `03:00` under `TZ=UTC`, because a local parse
 * turns a wall clock into an absolute instant and a DST jump inside the window
 * then moves it. `timezone` said America/New_York throughout and had no say in
 * either answer -- a setting that reads as authoritative and is not.
 *
 * `Date.UTC` has the same month and year rollover, and no zone rules at all.
 */
export function eventWindow({ start, minutes, timezone }: { start: string; minutes: number; timezone: string }): EventWindow {
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(start);
  if (parts === null) {
    throw new Error(`event-window could not read the event start "${start}" as a time.`);
  }
  if (!Number.isFinite(minutes) || minutes <= 0) {
    throw new Error(`event-window needs a positive number of minutes, got ${minutes}`);
  }
  if (timezone.trim() === '') throw new Error('event-window needs a timezone');
  const [year, month, day, hour, minute] = parts.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = parts[6] === undefined ? 0 : Number(parts[6]);
  const pad = (n: number) => String(n).padStart(2, '0');
  const wall = (at: Date) =>
    `${at.getUTCFullYear()}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}` +
    `T${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}:${pad(at.getUTCSeconds())}`;
  const begin = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return { start: wall(begin), end: wall(new Date(begin.getTime() + minutes * 60_000)), timezone };
}

const eventWindowFn: LibraryFunction = {
  name: 'event-window',
  label: 'Event start and end',
  description: 'Turn a wall-clock start plus a duration into {start, end, timezone} for a calendar event. Daylight-saving safe and independent of the server\'s own zone.',
  group: 'logic',
  uses: [],
  settings: {
    start: { kind: 'template', required: true, label: 'Start', description: 'Wall clock, YYYY-MM-DDTHH:MM or with seconds.' },
    minutes: { kind: 'template', required: false, label: 'Duration (minutes)', description: 'Leave empty to use the default duration.' },
    defaultMinutes: { kind: 'number', required: true, label: 'Default duration (minutes)', description: 'Used when no duration is given.' },
    timezone: { kind: 'text', required: true, label: 'Timezone', description: 'IANA zone the wall clock is in, e.g. America/New_York.' },
  },
  starter: { start: '', defaultMinutes: 60, timezone: 'America/New_York' },
  async run(_ctx, _caps, config) {
    const given = config['minutes'];
    const has = given !== undefined && given !== null && given !== '';
    return eventWindow({
      start: textSetting(config, 'start', 'event-window'),
      minutes: numberSetting(config, has ? 'minutes' : 'defaultMinutes', 'event-window', 1),
      timezone: textSetting(config, 'timezone', 'event-window'),
    });
  },
};

/** THE registry. Adding a function is one entry here; the `code` node and the catalog read this and nothing else. */
export const LIBRARY: readonly LibraryFunction[] = [sentMailSamplesFn, eventWindowFn];

export const libraryFunction = (name: string): LibraryFunction | undefined => LIBRARY.find((f) => f.name === name);
