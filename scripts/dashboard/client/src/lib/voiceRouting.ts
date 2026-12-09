/**
 * Head-anchored agent addressing -- which agent a wake turn was spoken to.
 *
 * RE-EXPORT ONLY, for the same reason `endword.ts` is one: the matcher lives in
 * `scripts/core/voice-routing.js` because more than one side needs it and they
 * must never disagree about a sentence. The client reducer shows the addressed
 * agent while the user is still speaking, and the finished transcript is
 * finalized through the same helper wherever it is delivered. A drift test can
 * compare two constants; it cannot compare two regexes that agree on every case
 * anyone thought to write down and differ on the one utterance that matters.
 *
 * See that file for why the head anchor tolerates a lead-in (the pre-roll ring
 * buffer puts the wake word's tail at the front of the transcript) and why the
 * lead-in is an allowlist rather than a character budget.
 */
export {
  matchHeadPhrase,
  stripHeadPhrase,
  resolveAddress,
  effectiveRoutingAgents,
  finalizeRoutedTranscript,
  parseBindPayload,
  hasDeliverableTurn,
  HEAD_LEAD_IN_WORDS,
  MAX_HEAD_LEAD_IN_TOKENS,
  MAIN_CHAT_WORKSPACE_ID,
  MANAGER_WORKSPACE_ID,
  isReservedTarget,
  reservedTargetName,
  ACTION_TYPES,
  TERMINAL_ACTION_TYPES,
  actionNamesWorkspace,
  UNADDRESSED_MODES,
  DEFAULT_UNADDRESSED,
  SYSTEM_PASTE_MODES,
  DEFAULT_SYSTEM_PASTE,
} from '../../../../core/voice-routing.js';

export type {
  VoiceRoutingConfig,
  VoiceRoutingAgent,
  VoiceEffectiveAgent,
  VoiceRoutingTarget,
  VoiceRoutedAction,
  VoiceActionType,
  VoiceTerminalActionType,
  VoiceUnaddressedMode,
  VoiceSystemPasteMode,
  FinalizedTranscript,
  VoiceWakeRole,
  VoiceWakeBinding,
  ParsedBind,
} from '../../../../core/voice-routing.js';
