/**
 * Picking a pre-rendered spoken cue.
 *
 * The audio is synthesized on the server when the settings are saved and at
 * boot, NEVER here: a cue that has to be synthesized arrives about the time the
 * user has started their next sentence, and a feedback sound that lands late is
 * worse than one that never plays -- it teaches you to distrust it.
 *
 * The manifest holds a LIST per stage on purpose. One fixed phrase per event
 * turns into a tone you stop hearing after a day, so a line is chosen at random
 * per play. See server/lib/voice-cue-render.js for the rendering side.
 */

/**
 * The stages that carry SPOKEN lines. Mirrors ROUTING_CUE_STAGES server-side.
 *
 * `sentFallback` is a stage of its own rather than a variant of `sent`, and the
 * distinction is load-bearing: with `routing.unaddressed: 'current'` a misheard
 * head phrase DELIVERS instead of cancelling, so a fallback that sounded like
 * an addressed send would leave a misroute with no signal at all. There is no
 * undo, so this cue is the only thing that makes one detectable.
 */
export type CueStage =
  | 'sent' | 'sentFallback' | 'switched' | 'captured' | 'cancelled' | 'replyFinished'
  // The terminal four: typed / ran / stopped / terminalSwitched. terminalRead
  // has NO stage -- the read-back content is the audio.
  | 'typed' | 'ran' | 'stopped' | 'terminalSwitched' | 'terminalShown';

export interface CueManifest {
  engineVersion: string;
  /** stage -> agent call phrase (or '*' for agentless) -> rendered file names. */
  stages: Partial<Record<CueStage, Record<string, string[]>>>;
  /** Present when nothing was rendered, saying why (e.g. TTS disabled). */
  note?: string;
}

/** Manifest key for a line that names no agent and is rendered once. */
const AGENTLESS = '*';

export function cueUrl(file: string): string {
  return `/api/voice/cues/${file}`;
}

/**
 * One rendered file for this stage, or null when there is nothing to play.
 *
 * NULL IS A NORMAL ANSWER, not an error: cues are optional, TTS may be off, and
 * a single line can fail to render without taking its stage down. Every caller
 * falls back to the existing beep, so this must never throw into the voice path.
 *
 * `random` is injected so the choice is testable; an off-by-one at the top of
 * the range would be an intermittently silent cue, which is the worst kind of
 * bug to reproduce.
 */
export function pickCueFile(
  manifest: CueManifest | null | undefined,
  stage: CueStage,
  agentPhrase: string | null | undefined,
  random: () => number = Math.random,
): string | null {
  const byAgent = manifest?.stages?.[stage];
  if (!byAgent) return null;

  // The agent's own lines first, then the agentless ones: a stage whose text
  // never names an agent (a bare "cancelled") is rendered once and shared.
  const lines = (agentPhrase && byAgent[agentPhrase]?.length)
    ? byAgent[agentPhrase]
    : byAgent[AGENTLESS];
  if (!lines || lines.length === 0) return null;

  const index = Math.min(lines.length - 1, Math.floor(random() * lines.length));
  return lines[index];
}

/**
 * Whether this stage has files rendered for this exact agent phrase.
 *
 * Since 2026-10-08 `{agent}` lines are rendered per agent ON DEMAND rather than
 * for every roster row on every save (258 files per render with 48 agents,
 * measured). A false here is the client's cue to ask for that agent's render;
 * the play itself still falls back through pickCueFile, unchanged.
 */
export function hasAgentLines(
  manifest: CueManifest | null | undefined,
  stage: CueStage,
  agentPhrase: string,
): boolean {
  return (manifest?.stages?.[stage]?.[agentPhrase]?.length ?? 0) > 0;
}
