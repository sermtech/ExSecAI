/**
 * The live dictation preview: the words being recognised, drawn in a chat
 * composer where they will land (docs/plans/2026-10-29-composer-live-dictation-preview.md,
 * docs/plans/2026-10-29-live-preview-everywhere.md).
 *
 * Pure rules only, so the placement and the "does this wake turn land here"
 * decision are tested without a microphone, a socket or a mounted provider.
 */
import { effectiveRoutingAgents, stripHeadPhrase } from './voiceRouting';
import { bindingTargetPhrase } from '../hooks/wakeTurnDelivery';
import type { VoiceRoutingAgent } from './voiceDefaults';
import type { VoiceUnaddressedMode } from './voiceRouting';

/**
 * A live partial and where its final will go: `sends` is true when the final is
 * sent ALONE, false when it is put into the composer.
 */
export interface LivePreview {
  text: string;
  sends: boolean;
}

/**
 * What a composer draws. `spoken` marks a preview from OUTSIDE the composer (a
 * wake turn, desk dictation), whose final lands through `useComposerSeed`'s
 * `spliceSpoken` at `at` (the caret of a focused composer) or, with no `at`,
 * `appendSpoken` -- both of which handle trailing whitespace differently from
 * the composer mic's own join (`useChatComposer#onVoiceTextUpdate`).
 */
export interface ComposerPreview extends LivePreview {
  spoken?: boolean;
  at?: number;
}

/** Who is speaking into a composer from outside it. */
export type RemotePreviewSource = 'wake' | 'desk';

export interface MirrorParts {
  before: string;
  /** Separator before the ghost: a space, or nothing. Unused when `ownLine`. */
  lead: string;
  /** The ghost goes on its own line under the typed text. */
  ownLine: boolean;
  ghost: string;
  trail: string;
  after: string;
}

/**
 * Where the ghost sits in the typed text -- by the SAME rule its final lands
 * with: on its own line when the final is sent alone; for a spoken preview, as
 * `spliceSpoken` splices at a caret or `appendSpoken` appends (end trimmed, one
 * space); for the composer mic, after the text with one space, untrimmed.
 */
export function mirrorParts(input: string, preview: ComposerPreview): MirrorParts {
  const ghost = preview.text;
  if (preview.sends) {
    return { before: input, lead: '', ownLine: input !== '', ghost, trail: '', after: '' };
  }
  if (preview.spoken && preview.at === undefined) {
    const before = input.trimEnd();
    return { before, lead: before ? ' ' : '', ownLine: false, ghost, trail: '', after: '' };
  }
  if (preview.spoken && preview.at !== undefined) {
    const at = Math.max(0, Math.min(preview.at, input.length));
    const before = input.slice(0, at);
    const after = input.slice(at);
    return {
      before,
      lead: before && !/\s$/.test(before) ? ' ' : '',
      ownLine: false,
      ghost,
      trail: after && !/^\s/.test(after) ? ' ' : '',
      after,
    };
  }
  return { before: input, lead: input ? ' ' : '', ownLine: false, ghost, trail: '', after: '' };
}

export interface WakePreviewContext {
  /** `routing.mode`: 'single' sends every turn to the main chat. */
  mode: 'single' | 'multi';
  unaddressed: VoiceUnaddressedMode;
  agents: readonly VoiceRoutingAgent[];
  /** The early, non-authoritative address latched from the live partial. */
  addressHeard: string | null;
  /** The workspace id of the chat on screen (MAIN_CHAT_WORKSPACE_ID for the main chat). */
  displayedWorkspaceId: string;
  mainChatWorkspaceId: string;
}

/**
 * Does the wake turn being captured land in the DISPLAYED composer, and how?
 * Null: it goes somewhere else (another agent, a view switch, a terminal) or
 * nowhere, and the header pill stays its only live view.
 *
 * Read from the same roster rows the router uses (`effectiveRoutingAgents`,
 * aliases included), never a second copy of the routing rule. The authoritative
 * route is still decided on the final; this only chooses where to DRAW words.
 */
export function wakePreviewPlacement(ctx: WakePreviewContext): { sends: boolean } | null {
  if (ctx.mode !== 'multi') {
    return ctx.displayedWorkspaceId === ctx.mainChatWorkspaceId ? { sends: true } : null;
  }
  if (ctx.addressHeard === null) {
    return ctx.unaddressed === 'cancel' ? null : { sends: true };
  }
  const heard = ctx.addressHeard.trim().toLowerCase();
  const row = effectiveRoutingAgents(ctx.agents).find((r) => r.phrase === heard);
  if (!row) {
    // A wake word bound to the main chat with no roster row is seeded with the
    // phrase `bindingTargetPhrase` gives it, and is delivered to the main chat.
    const mainPhrase = bindingTargetPhrase(ctx.agents, ctx.mainChatWorkspaceId);
    return mainPhrase !== null && heard === mainPhrase.toLowerCase()
      && ctx.displayedWorkspaceId === ctx.mainChatWorkspaceId ? { sends: true } : null;
  }
  const action = row.action ?? 'route';
  if (action === 'dictate') return { sends: false };
  if (action === 'route' && row.workspaceId === ctx.displayedWorkspaceId) return { sends: true };
  return null;
}

/**
 * The words to draw for a wake turn: the live partial WITHOUT the address the
 * final strips (`stripHeadPhrase`, the function `finalizeRoutedTranscript`
 * uses, with the session's own lead-in words), so the ghost does not visibly
 * lose "agent code," when the final lands. Unaddressed and single-mode turns
 * keep their text; only an address heard so far gives ''.
 */
export function wakePreviewText(
  interim: string,
  ctx: Pick<WakePreviewContext, 'mode' | 'agents' | 'addressHeard'>,
  leadInWords: readonly string[] | undefined,
): string {
  const text = interim.trim();
  if (ctx.mode !== 'multi' || ctx.addressHeard === null) return text;
  const phrases = effectiveRoutingAgents(ctx.agents).map((a) => a.phrase);
  return stripHeadPhrase(text, phrases, leadInWords ? { leadInWords: [...leadInWords] } : undefined);
}
