/**
 * Types for `voice-routing.js`, hand-written for the same reason `endword.d.ts`
 * is: the client imports the ONE matcher without widening `allowJs` across the
 * whole client tsconfig, which would pull every core module into the client's
 * type graph.
 */

/**
 * The terminal five (2026-08-28): address a PTY, never an agent, so like
 * 'dictate' their rows carry no workspaceId -- "which terminal" is the
 * server-held voice target. See voice-routing.js for what each type's empty
 * payload means.
 */
export type VoiceTerminalActionType =
  | 'terminal' | 'terminalRun' | 'terminalStop' | 'terminalRead' | 'terminalSelect'
  | 'terminalShow';

/** What a matched head phrase DOES. Absence of `action` on a row means 'route'.
 *  'stopAll' is the universal stop: speech, the running generations and the
 *  voice-target terminal, all interrupted at once. 'bind' re-points a wake word
 *  (its payload is read by `parseBindPayload`); workspace-less like dictate. */
export type VoiceActionType = 'route' | 'view' | 'dictate' | VoiceTerminalActionType | 'stopAll' | 'bind';

/**
 * What the DELIVERY layer is told to do -- the table's vocabulary plus
 * `'fallback'`, which core mints for an unaddressed turn and which no config
 * row may declare. Kept a separate type from `VoiceActionType` so the
 * validators cannot accidentally accept it as a row action.
 */
export type VoiceDeliveryActionType = VoiceActionType | 'fallback';

/** What an unmatched multi-mode turn means. */
export type VoiceUnaddressedMode = 'current' | 'cancel';

/**
 * How far dictated text travels off the page, least to most invasive: nowhere,
 * onto the Windows system clipboard, or that plus a Ctrl+V into the focused
 * window. See SYSTEM_PASTE_MODES in voice-routing.js.
 */
export type VoiceSystemPasteMode = 'off' | 'clipboard' | 'paste';

export interface VoiceRoutingAgent {
  phrase: string;
  /** Required for 'route' and 'view'; ABSENT on 'dictate', which names none. */
  workspaceId?: string;
  /** Absent means 'route' -- the live roster's rows carry no action field. */
  action?: VoiceActionType;
  /** Other spellings of `phrase` (a transcriber's V for a W); each acts as the phrase. */
  aliases?: string[];
}

/** One phrase the matcher accepts, with the configured row it came from. */
export interface VoiceEffectiveAgent {
  phrase: string;
  workspaceId?: string;
  action?: VoiceActionType;
  sourceIndex: number;
}

/** The roster as configured, plus aliases, plus the derived "switch to (agent) X" views. */
export function effectiveRoutingAgents(agents: readonly VoiceRoutingAgent[] | undefined): VoiceEffectiveAgent[];

export interface VoiceRoutingConfig {
  mode?: string;
  agents?: readonly VoiceRoutingAgent[];
  unaddressed?: VoiceUnaddressedMode;
}

/** Where a turn is DELIVERED. Only 'route' actions and the fallback produce one. */
export interface VoiceRoutingTarget {
  workspaceId: string;
  phrase: string;
}

/**
 * The ROW `resolveAddress` matched, in the table's own vocabulary: the action
 * as the config declares it (`action`), never the delivery instruction
 * (`type`). The two are different shapes on purpose -- only
 * `finalizeRoutedTranscript` mints a delivery action, and only it may say
 * `'fallback'`.
 */
export interface VoiceResolvedRow {
  phrase: string;
  /** Absent on a 'dictate' row, which names no workspace. */
  workspaceId?: string;
  action: VoiceActionType;
}

/** What to do, and where, for one finished turn. */
export interface VoiceRoutedAction {
  type: VoiceDeliveryActionType;
  /** Present for 'route' and 'view'; absent for 'dictate' and 'fallback'. */
  workspaceId?: string;
  /** The matched row's phrase; `''` on a fallback, which matched nothing. */
  phrase: string;
  /** "chat N" spoken right after an agent address (route/view of a workspace
   *  only; voice-chat-number.js). Absent = the picker rule. May be out of range:
   *  the delivery layer refuses it. */
  chatNumber?: number;
}

export interface FinalizeRoutedOptions {
  routing?: VoiceRoutingConfig;
  endpointMode?: string;
  endPhrases?: readonly string[];
  /**
   * The reducer closed this turn on an end phrase heard in a PARTIAL. Only the
   * reducer can know it, and it is what gates the drifted-final reconcile: the
   * final is a different decode and may no longer carry the phrase at its tail
   * (2026-08-27 case B). Endword mode only; ignored elsewhere.
   */
  closedByEndPhrase?: boolean;
  /**
   * The loaded wake words' distinctive tokens (`leadInWordsOf` in
   * voice-wake-set.js), absorbed ahead of a call phrase. ABSENT means the
   * default word set (`['jarvis']`); a caller holding a configured
   * `wake.words` must pass it.
   */
  leadInWords?: readonly string[];
  /**
   * The turn was opened by a BOUND wake word. A transcript head that names an
   * agent still wins; otherwise the turn routes to `workspaceId`. `phrase` is
   * the FIRED word's phrase, whose tokens are stripped from the payload head.
   * Absent on a general fire. Throws unless `routing.mode` is 'multi'.
   */
  wakeBinding?: VoiceWakeBinding;
}

export interface VoiceWakeBinding {
  workspaceId: string;
  phrase: string;
}

/** The lead-in option the head matchers accept. */
export interface HeadMatchOptions {
  leadInWords?: readonly string[];
}

/**
 * How the tail strip resolved -- the trace's answer to "why did the end phrase
 * survive / vanish". 'none' = not endword, or nothing at the tail and no
 * reconcile asked for; 'tail' = the end-anchored strip fired; the rest are the
 * bounded reconcile's outcomes (see endword.js#stripEndPhraseFromClosedTurn).
 */
export type EndStripOutcome =
  | 'none' | 'tail' | 'reconciled' | 'refused_outside_bound' | 'refused_no_occurrence';

export interface FinalizedTranscript {
  text: string;
  /**
   * null means SINGLE MODE (or routing absent) -- today's plain chat send. An
   * unaddressed multi turn is NOT null: under `'current'` it is a `'fallback'`
   * action, and under `'cancel'` it is null with `cancelled: 'no_address'`.
   * The distinction exists because the delivery layer must send those two to
   * different places and cannot tell them apart from a bare null.
   */
  action: VoiceRoutedAction | null;
  /**
   * 'no_address'   -- multi mode, nothing matched, policy 'cancel'. Not delivered.
   * 'empty_payload'-- a 'dictate' row with nothing to capture. A LOUD no-op.
   * 'dangling_binding' -- a bound wake word's workspace is named by no route
   *                 row (a stale config). Not delivered; text kept.
   * 'uncertain_address' -- the head is a roster phrase the recogniser damaged
   *                 (leading word lost, or one word off). Not delivered: the
   *                 words go to `suggestion`'s composer unsent, or to the
   *                 displayed composer when `suggestion` is null.
   */
  cancelled: 'no_address' | 'empty_payload' | 'dangling_binding' | 'uncertain_address' | null;
  /** With 'uncertain_address': the one route the damaged head points at, or null when two workspaces fit. */
  suggestion?: VoiceRoutedAction | null;
  /** A VIEW performed from a damaged head (it sends nothing). Trace only. */
  nearMiss?: boolean;
  /** How the endword tail strip resolved. Always present; 'none' outside endword. */
  endStrip: EndStripOutcome;
}

/** The reserved workspace id meaning "the main chat". See voice-routing.js. */
export declare const MAIN_CHAT_WORKSPACE_ID: 'main-chat';

/** The reserved workspace id meaning "the General Manager". See voice-routing.js. */
export declare const MANAGER_WORKSPACE_ID: 'manager';

/** A reserved target id (main chat or manager): names no workspace. */
export declare function isReservedTarget(id: unknown): boolean;

/** 'main chat' / 'manager' for a reserved id, else null. */
export declare function reservedTargetName(id: unknown): string | null;

export declare const HEAD_LEAD_IN_WORDS: readonly string[];
export declare const MAX_HEAD_LEAD_IN_TOKENS: number;
export declare const ACTION_TYPES: readonly VoiceActionType[];
export declare const TERMINAL_ACTION_TYPES: readonly VoiceTerminalActionType[];
/** Does a row of this action type NAME A WORKSPACE (route/view)? The one rule
 *  the validator and the resolver both ask. */
export declare function actionNamesWorkspace(action: string): boolean;
export declare const UNADDRESSED_MODES: readonly VoiceUnaddressedMode[];
export declare const DEFAULT_UNADDRESSED: VoiceUnaddressedMode;
export declare const SYSTEM_PASTE_MODES: readonly VoiceSystemPasteMode[];
export declare const DEFAULT_SYSTEM_PASTE: VoiceSystemPasteMode;

export declare function matchHeadPhrase(
  text: string, phrases: readonly (string | undefined)[], opts?: HeadMatchOptions,
): string | null;
export declare function stripHeadPhrase(
  text: string, phrases: readonly (string | undefined)[], opts?: HeadMatchOptions,
): string;
export declare function resolveAddress(
  text: string, routing?: VoiceRoutingConfig, opts?: HeadMatchOptions,
): VoiceResolvedRow | null;
export declare function finalizeRoutedTranscript(text: string, opts?: FinalizeRoutedOptions): FinalizedTranscript;
/** Is there anything to DO for this turn? A `view` with an empty payload still is.
 *  Takes the SUBSET it reads, so a caller that rebuilt the object (the delivery
 *  fork re-asks with the trimmed text) is not forced to invent an `endStrip`. */
export declare function hasDeliverableTurn(
  finalized: Pick<FinalizedTranscript, 'text' | 'action' | 'cancelled'>,
): boolean;

/** A wake word's role: general, bound to one roster target, or null (off). */
export type VoiceWakeRole = 'general' | { workspaceId: string } | null;

export type ParsedBind =
  | { head: string; role: VoiceWakeRole }
  | { error: 'unknown_wake_word' | 'unknown_target' | 'empty_payload' };

/**
 * What a `bind` turn asks for. `head` is the catalog head ID. Resolves names
 * only -- whether the change is allowed is the config save's decision, and
 * `words` is accepted for the contract and not consulted.
 */
export declare function parseBindPayload(
  payload: string,
  ctx: {
    catalog: readonly { id: string; phrase: string; names?: readonly string[] }[];
    words?: unknown;
    agents: readonly VoiceRoutingAgent[];
  },
): ParsedBind;
