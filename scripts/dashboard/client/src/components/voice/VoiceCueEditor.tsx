import { useState } from 'react';
import { AlertTriangle, ChevronRight } from 'lucide-react';
import type { CueManifest, CueStage } from '../../lib/voiceCues';
import { cueLineError } from '../../lib/voiceCueLint';
import { Chip } from './settingsControls';
import { Input } from '../ui/Field';
import { Button } from '../ui/Button';

/**
 * The spoken-cue line editor: the owner's alternative TTS lines per stage,
 * pre-rendered server-side and played at the turn boundaries.
 *
 * Its own component beside VoiceRosterEditor for the same reason that one is:
 * the 2000-line panel needs a great deal of scaffolding to render, and these
 * rules are worth testing directly.
 *
 * Every refusal here is one the SERVER also makes: `cueLineError` is the SAME
 * function `voice-config.js` throws with on PUT (scripts/core/voice-cue-lint.js,
 * imported through lib/voiceCueLint.ts), so the two cannot drift. Unlike the
 * end-phrase list, EMPTY IS LEGAL: cues are optional and a stage with no lines
 * falls back to the beep, so the last line's remove button works.
 *
 * The manifest is the render TRUTH: a user who typed three lines and got
 * silence must be able to see why (TTS disabled, or N lines failed to render),
 * which is what the note and the per-stage file counts are for.
 */

const STAGES: { stage: CueStage; label: string; when: string }[] = [
  { stage: 'sent', label: 'Sent', when: 'after a turn is delivered to the agent it named' },
  // The wording of this one is a safety feature, not a label. With "Fall back
  // to current chat" on, a misheard phrase DELIVERS instead of cancelling, and
  // this cue is the only signal that it went somewhere unintended -- so it must
  // not sound like the addressed send above, and it should say {agent}.
  {
    stage: 'sentFallback',
    label: 'Sent without an address',
    when: 'when no phrase matched and the turn went to the chat on screen -- say {agent} here, or you will not hear where it went',
  },
  {
    stage: 'switched',
    label: 'Switched view',
    when: 'when a "switch to" phrase moved the chat window and sent nothing',
  },
  {
    stage: 'captured',
    label: 'Captured',
    when: 'when a "dictate" phrase put the words in the composer and on the clipboard',
  },
  { stage: 'cancelled', label: 'Cancelled', when: 'when a turn was dropped instead of delivered' },
  { stage: 'replyFinished', label: 'Reply finished', when: 'when an agent\'s answer ends' },
  // The terminal four. All agentless: a terminal's name is dynamic, so a
  // pre-rendered line cannot carry it -- the spoken command echo names things.
  // There is no "read" stage on purpose: the read-back content IS the audio.
  { stage: 'typed', label: 'Typed into terminal', when: 'when a "terminal" phrase typed at the prompt without running' },
  { stage: 'ran', label: 'Ran in terminal', when: 'when a "run it" phrase pressed Enter' },
  { stage: 'stopped', label: 'Stopped terminal', when: 'when a "stop it" phrase sent Ctrl+C' },
  { stage: 'terminalSwitched', label: 'Terminal switched', when: 'when a "switch terminal" phrase moved the voice target' },
  { stage: 'terminalShown', label: 'Terminal shown', when: 'when a "show terminal" phrase put the terminal window on screen' },
];

export interface VoiceCueEditorProps {
  cues: {
    sent: readonly string[];
    sentFallback: readonly string[];
    switched: readonly string[];
    captured: readonly string[];
    cancelled: readonly string[];
    replyFinished: readonly string[];
    typed: readonly string[];
    ran: readonly string[];
    stopped: readonly string[];
    terminalSwitched: readonly string[];
    terminalShown: readonly string[];
  };
  /** GET /api/voice/cues -- what is actually rendered on disk, or null while loading. */
  manifest: CueManifest | null;
  onChange: (stage: CueStage, lines: string[]) => void;
  /** The configured wake vocabulary (`wakePhrasesOf(config)`), the server's refusal list. */
  wakePhrases: readonly string[];
}

/**
 * Stages whose whole job is to say WHERE a turn went, so a line without
 * `{agent}` cannot do it.
 *
 * A WARNING, never a refusal: "Sent." is a legitimate thing to want, and this
 * codebase has already 400'd a reasonable cue line once. But with the fallback
 * policy on, `sentFallback` is the only signal that a misheard phrase delivered
 * somewhere unintended -- and there is no undo -- so a line that cannot name
 * the destination is worth pointing at.
 */
const SHOULD_NAME_AGENT: readonly CueStage[] = ['sent', 'sentFallback'];

function missingAgentPlaceholder(stage: CueStage, lines: readonly string[]): boolean {
  if (!SHOULD_NAME_AGENT.includes(stage)) return false;
  return lines.length > 0 && lines.some((l) => !l.includes('{agent}'));
}

/** Every rendered file for one stage, across the per-agent expansion. */
function renderedCount(manifest: CueManifest | null, stage: CueStage): number {
  const byAgent = manifest?.stages?.[stage];
  if (!byAgent) return 0;
  return Object.values(byAgent).reduce((n, files) => n + files.length, 0);
}

function StageEditor({
  stage, label, when, lines, manifest, onChange, wakePhrases,
}: {
  stage: CueStage;
  label: string;
  when: string;
  lines: readonly string[];
  manifest: CueManifest | null;
  onChange: (stage: CueStage, lines: string[]) => void;
  wakePhrases: readonly string[];
}) {
  const [draft, setDraft] = useState('');
  const trimmed = draft.trim();
  const error = trimmed ? cueLineError(trimmed, wakePhrases) : null;

  const addLine = () => {
    if (!trimmed || error) return;
    onChange(stage, [...lines, trimmed]);
    setDraft('');
  };

  const files = renderedCount(manifest, stage);
  // Lines with {agent} are rendered per agent the first time that agent's cue
  // is needed, so 0 files (or a few) is normal and not "waiting for a save".
  const perAgent = lines.some((l) => l.includes('{agent}')) ? 'rendered per agent on first use' : null;

  const [open, setOpen] = useState(false);
  const count = lines.length === 0 ? 'beep' : `${lines.length} ${lines.length === 1 ? 'line' : 'lines'}`;
  const warnAgent = missingAgentPlaceholder(stage, lines);

  return (
    <div className="rounded-md border border-line">
      {/* FOLDED BY DEFAULT: eleven stages of chips and inputs were one long
          scroll. The name is EXACTLY the label (aria-label), and the count and
          the {agent} warning stay on the header so folding hides no problem. */}
      <button
        type="button"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-start gap-2 px-2 py-1.5 text-left coarse:min-h-11"
      >
        <ChevronRight className={`mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-muted transition-transform ${open ? 'rotate-90' : ''}`} />
        <span className="min-w-0 flex-1">
          <span className="block text-xs font-medium uppercase tracking-wider text-fg-muted">{label}</span>
          <span className="block text-micro text-fg-muted">plays {when}</span>
        </span>
        <span className="shrink-0 text-xs text-fg-2">{count}</span>
      </button>

      {/* A soft warning, deliberately not a refusal -- see SHOULD_NAME_AGENT. */}
      {warnAgent && (
        <p className="px-2 pb-1.5 text-micro text-warn">
          A line without {'{agent}'} cannot tell you where the turn went.
        </p>
      )}

      {open && (
        <div className="px-2 pb-2">
      {lines.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-1.5">
          {lines.map((line) => (
            <Chip
              key={line}
              text={line}
              onRemove={() => onChange(stage, lines.filter((l) => l !== line))}
              removeLabel={`Remove ${stage} cue line "${line}"`}
            />
          ))}
        </div>
      )}

      <div className="flex gap-1.5">
        <div className="min-w-0 flex-1">
          <Input
            aria-label={`Add a ${stage} cue line`}
            value={draft}
            placeholder={stage === 'sent' ? 'On its way to {agent}.' : 'a spoken line'}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') addLine(); }}
          />
        </div>
        <Button
          onClick={addLine}
          aria-label={`Add ${stage} cue line`}
          disabled={!trimmed || !!error}
          className="shrink-0"
        >
          Add
        </Button>
      </div>
      {error && <p className="mt-1 text-micro text-warn">{error}</p>}

      {/* The render truth for THIS stage. A stage with lines but no audio and
          no manifest note has simply not been reconciled yet (the render runs
          on save and at boot, never on a play path). */}
      {lines.length > 0 && !manifest?.note && (
        <p className="mt-1 text-micro text-fg-muted">
          {perAgent
            ? `${perAgent} -- ${files} audio file${files === 1 ? '' : 's'} rendered so far`
            : files > 0
              ? `${files} audio file${files === 1 ? '' : 's'} rendered`
              : 'not rendered yet -- audio is rendered when settings are saved and at server start'}
        </p>
      )}
        </div>
      )}
    </div>
  );
}

export default function VoiceCueEditor({ cues, manifest, onChange, wakePhrases }: VoiceCueEditorProps) {
  return (
    <div className="space-y-3">
      <p className="text-micro text-fg-muted leading-snug">
        Spoken confirmations, in the voice of the server speech engine. Write several lines per stage
        -- one is picked at random each time it plays, so it does not become a
        tone you stop hearing. <code>{'{agent}'}</code> is the only placeholder
        and becomes the agent&apos;s call phrase. A stage with no lines plays
        the beep instead.
      </p>

      {/* The one trace of a failed or disabled render. Without it, three typed
          lines and a silent room are indistinguishable from "no cues". */}
      {manifest?.note && (
        <p className="flex items-start gap-1.5 text-micro text-warn">
          <AlertTriangle className="mt-px h-3 w-3 shrink-0" />
          <span>{manifest.note}</span>
        </p>
      )}

      {STAGES.map(({ stage, label, when }) => (
        <StageEditor
          key={stage}
          stage={stage}
          label={label}
          when={when}
          lines={cues[stage]}
          manifest={manifest}
          onChange={onChange}
          wakePhrases={wakePhrases}
        />
      ))}
    </div>
  );
}
