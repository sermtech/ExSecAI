/**
 * Why a call phrase cannot join the roster, and what SHAPE a row it joins as.
 *
 * Separate from the editor component so the rules are importable without
 * dragging React in, and because every refusal here is one the SERVER also
 * makes (`validateRoutingCoherence` in scripts/core/voice-config.js). A UI that
 * accepts a config the server will reject is a UI that lies about what it saved,
 * so the two lists must say the same thing.
 */

import type { VoiceRoutingAgent, VoiceActionType } from './voiceDefaults';
import { wakePhraseIn } from './voiceCueLint';
import { MAIN_CHAT_WORKSPACE_ID, actionNamesWorkspace, effectiveRoutingAgents } from './voiceRouting';

/**
 * What the main chat is CALLED, in the one place both surfaces read it.
 *
 * The workspace picker labels the sentinel option with this and the bulk add
 * builds its phrase from it, so the option a user picks and the phrase they can
 * then speak cannot drift into two different names.
 */
export const MAIN_CHAT_NAME = 'Main chat';

/**
 * The phrase a one-click dictate row gets.
 *
 * A single literal, not a family: there is no parameterized dictate and the
 * head-prefix rule means a bare stem forecloses "dictate <anything>" forever
 * after, so this deliberately claims the short form and nothing else.
 */
export const DICTATE_PHRASE = 'dictate';

/** The form the matcher and the server compare in: trimmed and lowercased. */
function norm(p: string): string {
  return p.trim().toLowerCase();
}

/**
 * Every spoken form the owner CONFIGURED -- each row's phrase AND its aliases.
 * The server holds all of them to one duplicate and prefix rule
 * (`validateRoutingCoherence`), so every client check reads this list and never
 * `a.phrase` alone.
 */
function configuredForms(agents: readonly VoiceRoutingAgent[]): string[] {
  return agents.flatMap((a) => [a.phrase, ...(a.aliases ?? [])]).map(norm);
}

export function rosterPhraseError(
  phrase: string,
  existing: readonly VoiceRoutingAgent[],
  endPhrases: readonly string[],
  /** The configured wake vocabulary: `wakePhrasesOf(config)` (lib/voiceWakeSet). */
  wakePhrases: readonly string[],
): string | null {
  if (!phrase) return null;

  const forms = configuredForms(existing);
  if (forms.includes(phrase)) {
    return `"${phrase}" is already a call phrase.`;
  }

  // The matcher tries phrases longest-first, so a prefix IS reachable -- but the
  // speaker cannot tell which one they addressed, and the failure mode is a
  // silently misrouted turn. Refuse the ambiguity rather than resolving it.
  const clash = forms.find((f) => f.startsWith(`${phrase} `) || phrase.startsWith(`${f} `));
  if (clash) return `"${phrase}" is a prefix of "${clash}" -- one would shadow the other.`;

  // A call phrase that SAYS the wake phrase fires the detector inside the turn
  // it is meant to address. Same matcher the cue lint and the server use --
  // imported, not re-stated -- and it is the PHRASE or the name, never the bare
  // word "hey", which is ordinary English and whose refusal is a past bug.
  const wake = wakePhraseIn(phrase, wakePhrases);
  if (wake) return `"${phrase}" says the wake phrase "${wake}" -- it would wake the app.`;

  // An end phrase inside a call phrase would close the turn while the user is
  // still saying the agent's name.
  const end = endPhrases
    .map((e) => e.trim().toLowerCase())
    .find((e) => e && phrase.includes(e));
  if (end) return `"${phrase}" contains the end phrase "${end}", so the turn would end mid-name.`;

  return null;
}

/**
 * Why this alias list cannot be saved on the row `rowPhrase`, or null.
 *
 * The server holds an alias to exactly the rules a phrase is held to, so this
 * asks `rosterPhraseError` -- one definition, not a second opinion. The table it
 * checks against is every OTHER row (phrase and aliases), the row's own phrase,
 * and the aliases already accepted from this same list, so an alias equal to its
 * own phrase, to another row's form, or to a sibling alias is all refused. The
 * row's CURRENT aliases are left out: they are what is being replaced.
 */
export function rosterAliasesError(
  rowPhrase: string,
  aliases: readonly string[],
  agents: readonly VoiceRoutingAgent[],
  endPhrases: readonly string[],
  wakePhrases: readonly string[],
): string | null {
  const table: VoiceRoutingAgent[] = [
    ...agents.filter((a) => a.phrase !== rowPhrase),
    { phrase: rowPhrase },
  ];
  for (const raw of aliases) {
    const alias = norm(raw);
    const error = rosterPhraseError(alias, table, endPhrases, wakePhrases);
    if (error) return error;
    table.push({ phrase: alias });
  }
  return null;
}

/**
 * The CONFIGURED row a matched phrase came from, with its roster position, or
 * null when the phrase matches nothing. An alias and a derived "switch to"
 * phrase both resolve to the row that produced them, through the matcher's own
 * list (`effectiveRoutingAgents`), so the earcon (keyed on position) and the
 * spoken cue (keyed on the row's phrase) cannot disagree about what an
 * alias-addressed turn named.
 */
export function sourceRowFor(
  agents: readonly VoiceRoutingAgent[] | undefined,
  phrase: string,
): { index: number; row: VoiceRoutingAgent } | null {
  const hit = effectiveRoutingAgents(agents).find((a) => a.phrase === phrase);
  if (!hit) return null;
  const row = agents?.[hit.sourceIndex];
  return row ? { index: hit.sourceIndex, row } : null;
}

/**
 * Build the row an editor writes, with the two key rules applied in ONE place.
 *
 * Both are refusals on the server, so getting either wrong 400s the whole save:
 * a `dictate` row omits `workspaceId` ENTIRELY -- not an empty string and not a
 * present-but-undefined key, which is what a later `'workspaceId' in row` test
 * reads as "there is one" -- and a `route` row omits `action`, because absence
 * MEANS route and the live rows carry no action field.
 */
export function rosterRow(
  phrase: string,
  action: VoiceActionType,
  workspaceId?: string,
): VoiceRoutingAgent {
  // The workspace-less set is ASKED of voice-routing.js, the same function the
  // server validator and the resolver ask -- dictate and every terminal action
  // omit the key entirely.
  const row: VoiceRoutingAgent = actionNamesWorkspace(action) ? { phrase, workspaceId } : { phrase };
  if (action !== 'route') row.action = action;
  return row;
}

/**
 * The default terminal vocabulary, one definition site: the bulk-add button
 * writes these and the settings prose names them. Five literal rows -- there
 * is no parameterized phrase, exactly as the view family. "switch terminal"
 * beside "terminal" is LEGAL: neither is a head-prefix of the other, and the
 * matcher is head-anchored so mid-phrase containment can never steal a match.
 */
export const TERMINAL_ROW_DEFS: readonly { phrase: string; action: VoiceActionType }[] = [
  { phrase: 'terminal', action: 'terminal' },
  { phrase: 'run it', action: 'terminalRun' },
  // The universal stop REPLACED the terminal-only "stop it" row (owner ask,
  // 2026-08-28): "stop" is a head-prefix of "stop it", so the two cannot
  // coexist, and the wider stop subsumes the narrower one -- it sends Ctrl+C
  // to the voice-target terminal among everything else. terminalStop remains
  // a selectable action for anyone wanting a terminal-only phrase.
  { phrase: 'stop', action: 'stopAll' },
  { phrase: 'read it', action: 'terminalRead' },
  { phrase: 'switch terminal', action: 'terminalSelect' },
  { phrase: 'show terminal', action: 'terminalShow' },
];

/**
 * The terminal rows a one-click add would write -- the dictateRowFor argument,
 * five times over: a phrase you must know to type is a phrase nobody types,
 * and under `unaddressed: 'current'` an unmatched "run it, npm test" is SENT
 * to whatever agent is on screen. Skips anything `rosterPhraseError` would
 * refuse (taken, prefix clash, end-phrase collision) so one bad row cannot
 * 400 the whole save -- which also makes a second click a no-op.
 */
export function terminalRowsFor(
  existing: readonly VoiceRoutingAgent[],
  endPhrases: readonly string[],
  wakePhrases: readonly string[],
): VoiceRoutingAgent[] {
  const rows: VoiceRoutingAgent[] = [];
  const table = [...existing];
  for (const def of TERMINAL_ROW_DEFS) {
    // Checked against the table PLUS what this pass already produced, so the
    // five defaults cannot collide with each other through a user's edits.
    if (rosterPhraseError(def.phrase, table, endPhrases, wakePhrases)) continue;
    const row = rosterRow(def.phrase, def.action);
    rows.push(row);
    table.push(row);
  }
  return rows;
}

/** The spoken phrase a bulk-added "switch to" row gets, from the workspace NAME. */
function switchToPhraseFor(workspaceName: string): string {
  return `switch to ${workspaceName.trim().toLowerCase()}`;
}

/**
 * The `view` rows a bulk add would write, and only those.
 *
 * Derived from the WORKSPACE NAME, not from a call phrase. The matcher itself
 * also derives "switch to agent X" / "switch to X" from every "agent X" route
 * row at match time (core `effectiveRoutingAgents`, 2026-10-15), but those are
 * not rows: they cannot be edited or deleted, and they only exist for "agent X"
 * phrases. This bulk add writes REAL rows named after the workspace, for the
 * agents whose call phrase is not of that shape; a row it would write that a
 * configured phrase or alias already holds is skipped.
 *
 * ONLY FOR WORKSPACES ALREADY IN THE TABLE. "Switch to" is a companion for an
 * agent you have rostered, not a way to mint phrases for every workspace on the
 * machine: with 3 rostered agents and 20 workspaces the other 17 would become
 * live phrases nobody asked for, each one more surface for the duplicate and
 * prefix validators to 400 the whole save on.
 *
 * Skips anything that would be refused on save -- a workspace that already has
 * a view row, and a generated phrase that collides with any existing phrase --
 * because the server validates the WHOLE table and one bad generated row would
 * 400 the entire save. That is also what makes clicking twice a no-op.
 *
 * THE MAIN CHAT IS A CANDIDATE TOO, and leaving it out made the shared panel a
 * ONE-WAY DOOR: this walked the WORKSPACE REGISTRY, and the sentinel is not in
 * it -- it has no `fw-*` id, no directory and no agent -- so no "switch to main
 * chat" row could be produced and the owner could leave the main chat by voice
 * with no way back. It is offered on exactly the same terms as a workspace, i.e.
 * only when something in the table already points at it, so a table that cannot
 * speak to the main chat is not given a way back it never needed.
 */
export function switchToRowsFor(
  workspaces: readonly { id: string; name: string }[],
  existing: readonly VoiceRoutingAgent[],
): VoiceRoutingAgent[] {
  const rostered = new Set(existing.map((a) => a.workspaceId).filter(Boolean));
  const alreadyViewed = new Set(
    existing.filter((a) => a.action === 'view').map((a) => a.workspaceId),
  );
  // Phrases AND aliases: the server rejects a row equal to either.
  const taken = new Set(configuredForms(existing));
  const rows: VoiceRoutingAgent[] = [];
  const candidates = [{ id: MAIN_CHAT_WORKSPACE_ID, name: MAIN_CHAT_NAME }, ...workspaces];
  for (const w of candidates) {
    if (!rostered.has(w.id)) continue;
    if (alreadyViewed.has(w.id)) continue;
    const phrase = switchToPhraseFor(w.name);
    // Against `taken` AND against what this same pass already produced: two
    // workspaces can share a name, and the second would duplicate the first.
    if (taken.has(phrase)) continue;
    taken.add(phrase);
    rows.push(rosterRow(phrase, 'view', w.id));
  }
  return rows;
}

/**
 * The `dictate` row a one-click add would write, or null when it would be
 * refused.
 *
 * IT EXISTS BECAUSE A PHRASE YOU MUST KNOW TO TYPE IS A PHRASE NOBODY TYPES.
 * The live table had no dictate row at all, so with `routing.unaddressed:
 * 'current'` every "dictate, buy milk and eggs" matched nothing and became a
 * FALLBACK SEND -- five of them reached real agents in one hour, on words the
 * owner meant as a command. The capability was fully built and simply
 * unreachable, which is this codebase's most-repeated defect.
 *
 * Null rather than a thrown error or a row the server will reject: the button
 * asks this to decide whether to render enabled, and the answer doubles as the
 * idempotence guard, exactly as `switchToRowsFor`'s skips do. Every refusal is
 * `rosterPhraseError`'s, so this adds no second opinion about what is legal.
 */
export function dictateRowFor(
  existing: readonly VoiceRoutingAgent[],
  endPhrases: readonly string[],
  wakePhrases: readonly string[],
): VoiceRoutingAgent | null {
  if (rosterPhraseError(DICTATE_PHRASE, existing, endPhrases, wakePhrases)) return null;
  return rosterRow(DICTATE_PHRASE, 'dictate');
}

/**
 * Is this matched head phrase a terminalStop row? The early-stop decision
 * (docs/plans/2026-08-28-voice-terminal-control-design.md, phase 6), pure so
 * it is testable without mounting the wake agent.
 *
 * THE ONE SANCTIONED BEND of positive-early/negative-late: everything else
 * latched from a live partial may only drive an earcon, but a Ctrl+C is
 * harmless at an idle prompt and near-idempotent (the authoritative match at
 * the final fires it again), and its worst misfire -- interrupting a command
 * in a terminal the owner is watching -- is bounded and recoverable, unlike
 * every other action's. Speed IS the safety mechanism here: the voice stop
 * drops from ~3-5 s to ~1-2 s. Config-gated by `terminal.earlyStop`.
 */
export function isEarlyStopPhrase(
  agents: readonly VoiceRoutingAgent[],
  phrase: string,
): boolean {
  return earlyStopAction(agents, phrase) !== null;
}

/**
 * WHICH early fire a matched head phrase carries: 'terminalStop' (Ctrl+C to
 * the voice target) or 'stopAll' (everything), or null for no early fire.
 * Both qualify on the same argument -- every constituent is idempotent and
 * harmless against an already-stopped thing, and speed is the safety
 * mechanism. No other action type may join without that property.
 */
export function earlyStopAction(
  agents: readonly VoiceRoutingAgent[],
  phrase: string,
): 'terminalStop' | 'stopAll' | null {
  // Through the matcher's own phrase list, so an ALIAS of a stop row fires too.
  const row = effectiveRoutingAgents(agents).find((a) => a.phrase === phrase);
  if (row?.action === 'terminalStop' || row?.action === 'stopAll') return row.action;
  return null;
}

/**
 * The phrase a spoken cue should use to NAME a destination, or null.
 *
 * NOT `agents.find(a => a.workspaceId === id)`, which is what both call sites
 * used to be. One workspace legitimately carries TWO rows -- "agent anita"
 * (route) and "switch to anita" (view) -- and a bare find is FIRST-WINS on
 * array order, so a view row ahead of its route row makes the app say "No
 * address. Sent to switch to anita." and "switch to anita is done."
 *
 * That sentence is not hypothetical: `voice-cue-render.js#plan` expands
 * `{agent}` per ROW PHRASE and keys the manifest by that same phrase, so the
 * file really is rendered and really would be selected. It is the same hazard
 * that forced `switched` and `captured` to ship agentless defaults.
 *
 * THE ROUTE ROW IS THE ONE THAT READS AS A NAME. "agent anita" is how the user
 * addresses her; "switch to anita" is an instruction to the app, and reading it
 * back inside a sentence produces a sentence about the wrong thing. A row whose
 * `action` is ABSENT counts as route, because absence means route and the live
 * rows carry no action field -- get that wrong and the fix names the view row on
 * every real table.
 *
 * A view row is still better than nothing when it is the only row naming the
 * workspace: with no phrase the cue drops to its agentless line, which for
 * `sentFallback` cannot say where the turn went, and saying where is the whole
 * reason that stage exists.
 *
 * It lives here rather than inline in `Layout.tsx` because Layout cannot be
 * mounted in a unit test, and because there were TWO copies of the lookup --
 * the fallback cue and the replyFinished cue -- which is how two copies of a
 * rule start disagreeing.
 */
export function phraseForWorkspace(
  agents: readonly VoiceRoutingAgent[],
  workspaceId: string,
): string | null {
  const naming = agents.filter((a) => a.workspaceId === workspaceId);
  if (naming.length === 0) return null;
  const route = naming.find((a) => (a.action ?? 'route') === 'route');
  return (route ?? naming[0]).phrase;
}
