import { useCallback, useMemo, useState } from 'react';
import { Plus, X, AlertTriangle } from 'lucide-react';
import type {
  VoiceRoutingAgent, VoiceActionType, VoiceUnaddressedMode, VoiceSystemPasteMode,
} from '../../lib/voiceDefaults';
import { ACTION_TYPES, SYSTEM_PASTE_MODES, DEFAULT_SYSTEM_PASTE } from '../../lib/voiceDefaults';
import {
  rosterPhraseError, rosterAliasesError, rosterRow, switchToRowsFor, dictateRowFor, terminalRowsFor,
  MAIN_CHAT_NAME,
} from '../../lib/voiceRoster';
import { MAIN_CHAT_WORKSPACE_ID, MANAGER_WORKSPACE_ID, actionNamesWorkspace } from '../../lib/voiceRouting';
import { MANAGER_NAME } from '../chat/nav/nav-model';
import { Input, Select } from '../ui/Field';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';

/**
 * The voice action table: one spoken phrase per row, and what it does.
 *
 * Its own component rather than more of VoiceSettingsPanel, for the reason
 * VoiceSettingsCard is one: the panel is 2000 lines and needs a great deal of
 * scaffolding to render, and these rules are worth testing directly.
 *
 * ONE FLAT TABLE (2026-08-26). "agent anita" routes, "switch to anita" moves
 * the window, "dictate" captures -- three ROWS, not a grammar. There is no
 * prefix mechanism and no second slot, so "command dictate" is simply another
 * phrase for the same action.
 *
 * THERE IS NO HARNESS OR WORKING DIRECTORY HERE, and that is the design, not an
 * omission. A row points at a workspace; `CONFIG/workspaces.json`
 * already owns that workspace's directory and harness, and
 * `workspace-agent-manager.js` already runs that workspace's agent chats. A
 * second place to say "which folder, which harness" is how the two
 * places start disagreeing. The row SHOWS both, read-only, because that is what
 * the spoken turn will actually run as and the user should not have to go
 * looking.
 *
 * Every refusal below is one the SERVER also makes. A UI that accepts a config
 * the server will reject is a UI that lies about what was saved.
 */

export interface RosterWorkspace {
  id: string;
  name: string;
  directory: string;
  /** Nullable because workspaces.json stores it that way -- no declared harness
   *  resolves to pi at run time, and the row says so rather than showing blank. */
  agent?: string | null;
}

interface VoiceRosterEditorProps {
  routing: {
    mode: string;
    unaddressed: VoiceUnaddressedMode;
    /** Optional for the reason `VoiceRoutingAgent.action` is: every voice.json
     *  written before 2026-08-27 has no such key, and absence is a VALUE here
     *  ('off'), not an unset field. See `pasteModeOf`. */
    systemPaste?: VoiceSystemPasteMode;
    agents: readonly VoiceRoutingAgent[];
  };
  workspaces: readonly RosterWorkspace[];
  /** The configured end phrases, so a colliding call phrase can be refused. */
  endPhrases: readonly string[];
  /** The configured wake vocabulary (`wakePhrasesOf(config)`), so a self-waking phrase is refused. */
  wakePhrases: readonly string[];
  onChange: (patch: {
    mode?: string;
    unaddressed?: VoiceUnaddressedMode;
    systemPaste?: VoiceSystemPasteMode;
    agents?: VoiceRoutingAgent[];
  }) => void;
}

/** What each action does, in the user's words rather than the config's. */
const ACTION_LABELS: Record<VoiceActionType, string> = {
  route: 'Route',
  view: 'View',
  dictate: 'Dictate',
  terminal: 'Terminal: type',
  terminalRun: 'Terminal: run',
  terminalStop: 'Terminal: stop',
  terminalRead: 'Terminal: read',
  terminalSelect: 'Terminal: switch',
  terminalShow: 'Terminal: show',
  stopAll: 'Stop everything',
  bind: 'Bind wake word',
};

/** Absence of `action` means route -- so the select must SHOW route, not blank. */
function actionOf(agent: VoiceRoutingAgent): VoiceActionType {
  return agent.action ?? 'route';
}

/**
 * HOW FAR DICTATED TEXT TRAVELS, in the owner's words rather than the config's.
 *
 * A map keyed on the mode rather than three literal `<option>`s, for the reason
 * ACTION_LABELS is one: TypeScript then refuses to compile a fourth mode added
 * to core without a label, instead of rendering it as a blank line the owner
 * would have to guess at. The VALUES come from `SYSTEM_PASTE_MODES`, so the
 * picker cannot offer something the server will refuse.
 */
const SYSTEM_PASTE_LABELS: Record<VoiceSystemPasteMode, string> = {
  off: 'Keep it on this page',
  clipboard: 'Copy it to the system clipboard',
  paste: 'Copy it and paste it where I am typing',
};

/** Absence means 'off' -- the same answer `resolveSystemPasteMode` gives at the
 *  gate, and the only safe one: this setting presses keys on the owner's PC. */
function pasteModeOf(declared: VoiceSystemPasteMode | undefined): VoiceSystemPasteMode {
  return declared ?? DEFAULT_SYSTEM_PASTE;
}

/**
 * Which rows need the workspace picker -- asked of voice-routing.js, the SAME
 * function the server validator and the resolver ask, so the picker cannot
 * appear on a row whose save would be refused for carrying an id.
 */
function needsWorkspace(action: VoiceActionType): boolean {
  return actionNamesWorkspace(action);
}

/** What a workspace-less terminal row DOES, since it has no destination line. */
const TERMINAL_ACTION_DESCRIPTIONS: Partial<Record<VoiceActionType, string>> = {
  terminal: 'types the payload at the voice-target terminal (never runs it)',
  terminalRun: 'types the payload and presses Enter -- alone, it runs the staged line',
  terminalStop: 'sends Ctrl+C to the voice-target terminal',
  terminalRead: 'reads the terminal tail aloud',
  terminalSelect: 'points voice at the terminal named in the payload',
  terminalShow: 'opens the terminal window; a spoken name also retargets voice first',
  stopAll: 'stops speech, the running agents and the voice-target terminal at once',
};

/**
 * What this row says its destination is -- or null when it names a workspace
 * that is not there.
 *
 * NULL IS THE MISSING-WORKSPACE CASE, which is why the caller renders the
 * warning on exactly that answer instead of re-deriving the same three-term
 * condition beside it: two spellings of one question is how the row ends up
 * showing a name and a warning, or neither.
 */
function destinationLabel(
  action: VoiceActionType,
  workspaceId: string | undefined,
  ws: RosterWorkspace | undefined,
): string | null {
  // A dictate row names no destination on purpose, so it says what it does
  // instead of leaving the line blank.
  if (action === 'dictate') return 'to the composer and the clipboard';
  // Same for the terminal rows: their destination is the SERVER-held voice
  // target, decided at speak time, so the row says what it does.
  const terminalDesc = TERMINAL_ACTION_DESCRIPTIONS[action];
  if (terminalDesc) return terminalDesc;
  // The main-chat sentinel has no workspace behind it BY DESIGN -- no
  // directory, no harness -- so the row says what it is instead of flagging the
  // one legal non-workspace id.
  if (workspaceId === MAIN_CHAT_WORKSPACE_ID) return 'Main chat -- the shared chat panel';
  // Chief is reserved the same way: a General chat chosen by role, no workspace.
  if (workspaceId === MANAGER_WORKSPACE_ID) return `${MANAGER_NAME} -- sees and routes work to every agent`;
  if (!ws) return null;
  // workspaces.json stores "claude"; the chat lanes accept only "claude-code".
  // Showing the stored spelling would make the row disagree with the runtime.
  const harness = ws.agent === 'claude' || ws.agent === 'claude-code' ? 'claude code' : 'pi';
  return `${ws.name} (${harness}) -- ${ws.directory}`;
}

interface RosterGroup {
  key: string;
  name: string;
  /** undefined: no detail line (Commands). null: the workspace is missing. */
  detail?: string | null;
  missingId?: string;
  rank: number;
  rows: VoiceRoutingAgent[];
}

/**
 * Rows grouped by destination: Main chat first, workspaces alphabetically,
 * Commands (rows with no workspace) last. The destination line is computed once
 * per group by `destinationLabel`, the same function that used to run per row.
 */
function groupRoster(
  agents: readonly VoiceRoutingAgent[],
  byId: ReadonlyMap<string, RosterWorkspace>,
): RosterGroup[] {
  const map = new Map<string, RosterGroup>();
  for (const agent of agents) {
    const id = agent.workspaceId;
    let key: string;
    if (!id) key = '@commands';
    else if (id === MAIN_CHAT_WORKSPACE_ID) key = '@main';
    else if (id === MANAGER_WORKSPACE_ID) key = '@chief';
    else key = `ws:${id}`;
    let g = map.get(key);
    if (!g) {
      if (key === '@commands') {
        g = { key, name: 'Commands', rank: 2, rows: [] };
      } else if (key === '@main') {
        g = { key, name: 'Main chat', rank: 0, rows: [], detail: destinationLabel('route', id, undefined) };
      } else if (key === '@chief') {
        g = { key, name: MANAGER_NAME, rank: 0, rows: [], detail: destinationLabel('route', id, undefined) };
      } else {
        const ws = byId.get(id as string);
        g = {
          key, name: ws ? ws.name : String(id), rank: 1, rows: [],
          detail: destinationLabel('route', id, ws), missingId: id,
        };
      }
      map.set(key, g);
    }
    g.rows.push(agent);
  }
  return [...map.values()].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
}

export default function VoiceRosterEditor({
  routing, workspaces, endPhrases, wakePhrases, onChange,
}: VoiceRosterEditorProps) {
  const [phraseDraft, setPhraseDraft] = useState('');
  const [workspaceDraft, setWorkspaceDraft] = useState('');
  const [actionDraft, setActionDraft] = useState<VoiceActionType>('route');

  // Memoized: `?? []` mints a new array every render, and three hooks below
  // depend on it.
  const agents = useMemo(() => routing.agents ?? [], [routing.agents]);
  const normalized = phraseDraft.trim().toLowerCase();
  const error = useMemo(
    () => rosterPhraseError(normalized, agents, endPhrases, wakePhrases),
    [normalized, agents, endPhrases, wakePhrases],
  );

  const byId = useMemo(
    () => new Map(workspaces.map((w) => [w.id, w])),
    [workspaces],
  );

  // ONE definition of "this draft can be added", asked by the Add button's
  // disabled state AND by the Enter key, which does not go through the button.
  const canAdd = !!normalized && !error
    && (!needsWorkspace(actionDraft) || !!workspaceDraft);

  const addAgent = useCallback(() => {
    if (!canAdd) return;
    // `rosterRow` owns the two key rules (a dictate row carries NO workspaceId
    // key, a route row carries no action key) -- both are server refusals, and
    // this editor writes rows in three places.
    onChange({ agents: [...agents, rosterRow(normalized, actionDraft, workspaceDraft)] });
    setPhraseDraft('');
    setWorkspaceDraft('');
    setActionDraft('route');
  }, [canAdd, normalized, workspaceDraft, actionDraft, agents, onChange]);

  const removeAgent = useCallback((phrase: string) => {
    const next = agents.filter((a) => a.phrase !== phrase);
    // Multi mode with an empty roster CANCELS EVERY TURN it hears, and the
    // server refuses to store it. Dropping back to single mode is the only
    // coherent reading of "I removed my last row".
    onChange(next.length === 0 ? { mode: 'single', agents: [] } : { agents: next });
  }, [agents, onChange]);

  const setRowAction = useCallback((phrase: string, action: VoiceActionType) => {
    onChange({
      // Rebuilt through the same `rosterRow` an added row goes through, so
      // changing TO dictate drops the workspace (it would be refused on save,
      // and leaving it would make the row look like it still points somewhere).
      agents: agents.map((a) => (
        a.phrase === phrase
          ? { ...rosterRow(a.phrase, action, a.workspaceId), ...(a.aliases ? { aliases: a.aliases } : {}) }
          : a
      )),
    });
  }, [agents, onChange]);

  // Other spellings, comma-separated, stored in the form the matcher matches.
  // An empty field removes the key rather than storing [].
  //
  // Held to the SERVER's rules (rosterAliasesError), so a value it would 400 is
  // refused here with the reason and never sent -- which is what used to leave
  // a refused value on screen looking saved. The field is NOT re-keyed on commit:
  // the save is not optimistic, so a re-key would flash the old stored value
  // until the server answered.
  const [aliasErrors, setAliasErrors] = useState<Record<string, string>>({});
  const setRowAliases = useCallback((phrase: string, raw: string) => {
    const aliases = raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    const row = agents.find((a) => a.phrase === phrase);
    if (!row || (row.aliases ?? []).join(',') === aliases.join(',')) return;
    const problem = rosterAliasesError(phrase, aliases, agents, endPhrases, wakePhrases);
    if (problem) {
      setAliasErrors((prev) => ({ ...prev, [phrase]: problem }));
      return;
    }
    setAliasErrors((prev) => {
      const { [phrase]: _cleared, ...rest } = prev;
      return rest;
    });
    onChange({
      agents: agents.map((a) => {
        if (a.phrase !== phrase) return a;
        const { aliases: _old, ...rest } = a;
        return aliases.length > 0 ? { ...rest, aliases } : rest;
      }),
    });
  }, [agents, endPhrases, wakePhrases, onChange]);

  // The bulk convenience for question 7: a "switch to X" family is one literal
  // row per agent, and typing twelve by hand is how a roster ends up with gaps
  // nothing tells you about. It WRITES REAL ROWS -- after the click they are
  // ordinary rows, editable, deletable, and collision-checked on save like any
  // other. The matcher also derives "switch to agent X" / "switch to X" from
  // every "agent X" route row at match time (effectiveRoutingAgents), but
  // derived phrases are not rows -- they cannot be edited or deleted -- so this
  // button is still how an agent whose call phrase is not "agent X" gets one,
  // named after its workspace.
  const pendingSwitchRows = useMemo(
    () => switchToRowsFor(workspaces, agents),
    [workspaces, agents],
  );
  const addSwitchToRows = useCallback(() => {
    if (pendingSwitchRows.length === 0) return;
    onChange({ agents: [...agents, ...pendingSwitchRows] });
  }, [pendingSwitchRows, agents, onChange]);

  // The same argument as the bulk add, for the one row that has no family: a
  // phrase you must know to type is a phrase nobody types, and the live table
  // had NO dictate row -- so every "dictate, buy milk" matched nothing and, under
  // the 'current' policy, was SENT to an agent. Null means the phrase would be
  // refused (already present, or a prefix clash), which is both the disabled
  // state and what makes a second click a no-op.
  const pendingDictateRow = useMemo(
    () => dictateRowFor(agents, endPhrases, wakePhrases),
    [agents, endPhrases, wakePhrases],
  );
  const addDictateRow = useCallback(() => {
    if (!pendingDictateRow) return;
    onChange({ agents: [...agents, pendingDictateRow] });
  }, [pendingDictateRow, agents, onChange]);

  // The terminal vocabulary, on the same argument as the dictate row: the
  // capability ships in this build, and a phrase you must know to type is a
  // phrase nobody types. Refused rows are skipped, which is also the
  // idempotence guard.
  const pendingTerminalRows = useMemo(
    () => terminalRowsFor(agents, endPhrases, wakePhrases),
    [agents, endPhrases, wakePhrases],
  );
  const addTerminalRows = useCallback(() => {
    if (pendingTerminalRows.length === 0) return;
    onChange({ agents: [...agents, ...pendingTerminalRows] });
  }, [pendingTerminalRows, agents, onChange]);

  const [filter, setFilter] = useState('');
  const needle = filter.trim().toLowerCase();
  const allGroups = useMemo(() => groupRoster(agents, byId), [agents, byId]);
  const groups = useMemo(() => {
    if (!needle) return allGroups;
    const out: RosterGroup[] = [];
    for (const g of allGroups) {
      // A destination-name hit keeps the whole group; otherwise only rows
      // whose phrase or any alias matches.
      const rows = g.name.toLowerCase().includes(needle)
        ? g.rows
        : g.rows.filter((a) => a.phrase.toLowerCase().includes(needle)
          || (a.aliases ?? []).some((al) => al.toLowerCase().includes(needle)));
      if (rows.length > 0) out.push({ ...g, rows });
    }
    return out;
  }, [allGroups, needle]);
  const shownCount = groups.reduce((n, g) => n + g.rows.length, 0);

  if (routing.mode !== 'multi') return null;

  return (
    <div className="space-y-2">
      {/* THE LIST IS GROUPED BY DESTINATION (2026-10-21): a roster of 48 rows had
          26 "switch to X" twins of an "agent X" row, so every card repeated the
          same workspace line. The destination is said ONCE per group; a row is
          one compact line. The filter is local UI state and is never saved. */}
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <Input
            aria-label="Filter agent phrases"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter phrases or workspaces"
          />
        </div>
        <span className="shrink-0 text-xs text-fg-muted">
          {needle
            ? `${shownCount} of ${agents.length} ${agents.length === 1 ? 'phrase' : 'phrases'}`
            : `${agents.length} ${agents.length === 1 ? 'phrase' : 'phrases'}`}
        </span>
      </div>

      <div className="max-h-96 space-y-2 overflow-y-auto">
        {needle && groups.length === 0 && (
          <p className="text-xs text-fg-muted">No phrases match this filter.</p>
        )}
        {groups.map((group) => (
          <div key={group.key} data-group={group.key} className="space-y-1">
            <div className="px-1 text-xs">
              <div className="flex items-baseline gap-2">
                <span className="font-medium text-fg">{group.name}</span>
                <span className="text-fg-muted">{group.rows.length}</span>
              </div>
              {group.detail !== undefined && (
                <div className="text-fg-muted truncate">
                  {/* No label means the rows point at an id that is not there. A
                      dead id is a call phrase that cancels every turn it hears,
                      so it is called out here rather than only failing at save. */}
                  {group.detail ?? (
                    <span className="inline-flex items-center gap-1 text-warn">
                      <AlertTriangle className="w-3 h-3" />
                      missing workspace {group.missingId}
                    </span>
                  )}
                </div>
              )}
            </div>
            {group.rows.map((agent) => {
              const action = actionOf(agent);
              return (
                <div
                  key={agent.phrase}
                  className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 gap-y-1 rounded-md border border-line px-2 py-1 text-sm sm:grid-cols-[minmax(0,12rem)_auto_minmax(0,1fr)_auto]"
                  title={TERMINAL_ACTION_DESCRIPTIONS[action]}
                >
                  <span className="truncate font-medium">{agent.phrase}</span>
                  <div className="w-36">
                    <Select
                      aria-label={`Action for ${agent.phrase}`}
                      value={action}
                      onChange={(e) => setRowAction(agent.phrase, e.target.value as VoiceActionType)}
                    >
                      {ACTION_TYPES.map((t) => (
                        <option key={t} value={t}>{ACTION_LABELS[t]}</option>
                      ))}
                    </Select>
                  </div>
                  {/* Other spellings the transcriber produces ("agent vilma" for
                      "agent wilma"). Keyed on the stored list so a saved change
                      re-seeds it; committed on blur or Enter. On a phone it drops
                      to its own line under the phrase. */}
                  <div className="order-last col-span-full min-w-0 sm:order-none sm:col-span-1">
                    <Input
                      key={`${agent.phrase}|${(agent.aliases ?? []).join(',')}`}
                      aria-label={`Other spellings of ${agent.phrase}`}
                      defaultValue={(agent.aliases ?? []).join(', ')}
                      placeholder="other spellings, comma-separated"
                      onBlur={(e) => setRowAliases(agent.phrase, e.currentTarget.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') setRowAliases(agent.phrase, e.currentTarget.value); }}
                    />
                  </div>
                  <IconButton
                    icon={X}
                    size="sm"
                    label={`Remove ${agent.phrase}`}
                    onClick={() => removeAgent(agent.phrase)}
                    className="shrink-0"
                  />
                  {aliasErrors[agent.phrase] && (
                    <p className="order-last col-span-full text-xs text-warn">{aliasErrors[agent.phrase]}</p>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {/* WRAPS. Four controls do not fit one line on a phone: measured at a 390px
          viewport the workspace picker ran 78px past the right edge and at 360px
          it ran 108px, unreachable -- and with no document scroll to reveal it,
          because the panel clips. The desktop layout is unchanged; the row just
          flows onto a second line when it must. `min-w-0` on the input is what
          lets it actually shrink, since a flex item's default min-width is its
          content. */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 basis-40">
          <Input
            value={phraseDraft}
            onChange={(e) => setPhraseDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') addAgent(); }}
            placeholder="spoken phrase, e.g. agent work"
          />
        </div>
        <div className="w-full sm:w-auto">
          <Select
            aria-label="Action"
            value={actionDraft}
            onChange={(e) => setActionDraft(e.target.value as VoiceActionType)}
          >
            {ACTION_TYPES.map((t) => (
              <option key={t} value={t}>{ACTION_LABELS[t]}</option>
            ))}
          </Select>
        </div>
        {/* ABSENT for dictate, never disabled: a dictate row names no workspace,
            and the rule this codebase already follows is that a control whose
            capability is false is not rendered. */}
        {needsWorkspace(actionDraft) && (
          <div className="w-full sm:w-auto">
          <Select
            aria-label="Workspace"
            value={workspaceDraft}
            onChange={(e) => setWorkspaceDraft(e.target.value)}
          >
            <option value="">Workspace...</option>
            {/* The reserved main-chat target, so multi mode keeps a spoken route
                to the shared panel -- without one, every turn meant for the main
                chat cancels as no_address (61 did, in the owner's log). */}
            {/* One definition of what the main chat is CALLED: the bulk add
                builds "switch to main chat" from this same constant, so the
                option you pick and the phrase you can then speak cannot drift
                into two different names. */}
            <option value={MAIN_CHAT_WORKSPACE_ID}>{MAIN_CHAT_NAME}</option>
            <option value={MANAGER_WORKSPACE_ID}>{MANAGER_NAME}</option>
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>{w.name}</option>
            ))}
          </Select>
          </div>
        )}
        <Button icon={Plus} onClick={addAgent} disabled={!canAdd}>
          Add row
        </Button>
      </div>

      {error && <p className="text-xs text-warn">{error}</p>}

      {/* WRAPS, for the reason the draft row above does: two buttons do not fit
          one line on a 360px phone, and this panel clips rather than scrolling
          sideways, so an un-wrapped second button would be unreachable. */}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" icon={Plus} onClick={addSwitchToRows} disabled={pendingSwitchRows.length === 0}>
          Add switch-to rows for all agents
          {pendingSwitchRows.length > 0 && ` (${pendingSwitchRows.length})`}
        </Button>
        {/* Beside the bulk button, not inside the draft row: both are "write the
            row I would otherwise have to know the wording for". */}
        <Button size="sm" icon={Plus} onClick={addDictateRow} disabled={!pendingDictateRow}>
          Add a dictate row
        </Button>
        <Button
          size="sm"
          icon={Plus}
          onClick={addTerminalRows}
          disabled={pendingTerminalRows.length === 0}
          title='Adds "terminal", "run it", "stop it", "read it" and "switch terminal"'
        >
          Add terminal rows
          {pendingTerminalRows.length > 0 && ` (${pendingTerminalRows.length})`}
        </Button>
      </div>

      {/* THE POLICY LIVES WITH THE TABLE because it decides what happens to a
          phrase that is NOT in it. Worded as outcomes, not enum names: "current"
          and "cancel" say nothing about what the user will hear. */}
      <label className="flex flex-col gap-1 pt-1 text-xs text-fg-muted">
        When nothing matched
        <Select
          aria-label="Unaddressed turns"
          value={routing.unaddressed}
          onChange={(e) => onChange({ unaddressed: e.target.value as VoiceUnaddressedMode })}
        >
          <option value="current">Send to the chat on screen</option>
          <option value="cancel">Cancel the turn</option>
        </Select>
      </label>

      {/* HOW FAR A DICTATE ROW'S TEXT TRAVELS. Beside the unaddressed policy
          because both answer "what happens to the words once the turn ends",
          and because the dictate rows this applies to are in the table above.
          Worded as outcomes for the same reason: 'clipboard' and 'paste' say
          nothing about what the owner will experience, and one of them presses
          keys on their machine.

          IT PATCHES ALONE. `agents` stays undefined so the panel takes its
          policy-only path -- sending an undefined list beside this would wipe
          the table the server merges over. */}
      <label className="flex flex-col gap-1 pt-1 text-xs text-fg-muted">
        Where dictated text goes
        <Select
          aria-label="Dictated text"
          value={pasteModeOf(routing.systemPaste)}
          onChange={(e) => onChange({ systemPaste: e.target.value as VoiceSystemPasteMode })}
        >
          {SYSTEM_PASTE_MODES.map((m) => (
            <option key={m} value={m}>{SYSTEM_PASTE_LABELS[m]}</option>
          ))}
        </Select>
        {/* SAID BEFORE IT HAPPENS, not discovered. A paste is a synthetic
            Ctrl+V into an application this app did not open and cannot see --
            possibly a terminal. Both non-off modes also need the dashboard to be
            running on the PC being typed on, which is not true from a phone. */}
        <span>
          Paste presses Ctrl+V into whatever window has focus, which is often not
          this one. Both options act on the PC running the dashboard.
        </span>
      </label>
    </div>
  );
}
