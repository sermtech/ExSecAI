// @vitest-environment jsdom
/**
 * The voice agent roster editor.
 *
 * Its own component rather than more of VoiceSettingsPanel, for the reason
 * VoiceSettingsCard is: the 2000-line panel needs a great deal of scaffolding to
 * render, and the rules here are worth testing directly.
 *
 * The rules exist because each one produces a roster that cannot do its job.
 * They are refusals, not warnings: the server refuses the same things, and a UI
 * that lets you type a config the server will reject is a UI that lies.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import VoiceRosterEditor from './VoiceRosterEditor';
import { MAIN_CHAT_WORKSPACE_ID } from '../../lib/voiceRouting';

const WORKSPACES = [
  { id: 'fw-work', name: 'work', directory: 'E:/projects/work', agent: 'pi' },
  { id: 'fw-personal', name: 'personal', directory: 'E:/projects/personal', agent: 'claude' },
];

function renderEditor(overrides = {}) {
  const onChange = vi.fn();
  const props = {
    routing: {
      mode: 'multi' as const,
      unaddressed: 'current' as const,
      systemPaste: 'off' as const,
      agents: [{ phrase: 'agent work', workspaceId: 'fw-work' }],
    },
    workspaces: WORKSPACES,
    endPhrases: ['send it'],
    wakePhrases: ['hey jarvis', 'jarvis'],
    onChange,
    ...overrides,
  };
  render(<VoiceRosterEditor {...props} />);
  return { onChange };
}

afterEach(cleanup);

describe('mode', () => {
  it('shows the roster in multi mode', () => {
    renderEditor();
    expect(screen.getByText('agent work')).toBeTruthy();
  });

  it('hides the roster entirely in single mode -- an absent control, not a disabled one', () => {
    renderEditor({ routing: { mode: 'single', unaddressed: 'current', agents: [] } });
    expect(screen.queryByPlaceholderText(/spoken phrase/i)).toBeNull();
  });
});

describe('adding an agent', () => {
  it('stores the phrase lowercased and trimmed -- the form the matcher matches', () => {
    const { onChange } = renderEditor({ routing: { mode: 'multi', unaddressed: 'current', agents: [] } });
    fireEvent.change(screen.getByPlaceholderText(/spoken phrase/i), { target: { value: '  Agent Work  ' } });
    fireEvent.change(screen.getByLabelText(/workspace/i), { target: { value: 'fw-work' } });
    fireEvent.click(screen.getByRole('button', { name: /add row/i }));

    expect(onChange).toHaveBeenCalledWith({
      agents: [{ phrase: 'agent work', workspaceId: 'fw-work' }],
    });
  });

  it('refuses a duplicate phrase and says why', () => {
    const { onChange } = renderEditor();
    fireEvent.change(screen.getByPlaceholderText(/spoken phrase/i), { target: { value: 'agent work' } });
    fireEvent.change(screen.getByLabelText(/workspace/i), { target: { value: 'fw-personal' } });
    fireEvent.click(screen.getByRole('button', { name: /add row/i }));

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText(/already/i)).toBeTruthy();
  });

  it('refuses a phrase that PREFIXES an existing one', () => {
    // The matcher tries longest-first so a prefix is reachable, but the SPEAKER
    // cannot tell which they addressed, and the failure is a misrouted turn.
    const { onChange } = renderEditor();
    fireEvent.change(screen.getByPlaceholderText(/spoken phrase/i), { target: { value: 'agent' } });
    fireEvent.change(screen.getByLabelText(/workspace/i), { target: { value: 'fw-personal' } });
    fireEvent.click(screen.getByRole('button', { name: /add row/i }));

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText(/prefix/i)).toBeTruthy();
  });

  it('refuses a phrase containing an END phrase', () => {
    // It would end the turn while the user is still naming the agent.
    const { onChange } = renderEditor();
    fireEvent.change(screen.getByPlaceholderText(/spoken phrase/i), { target: { value: 'agent send it' } });
    fireEvent.change(screen.getByLabelText(/workspace/i), { target: { value: 'fw-personal' } });
    fireEvent.click(screen.getByRole('button', { name: /add row/i }));

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText(/end phrase/i)).toBeTruthy();
  });

  it('refuses an entry with no workspace chosen', () => {
    const { onChange } = renderEditor();
    fireEvent.change(screen.getByPlaceholderText(/spoken phrase/i), { target: { value: 'agent other' } });
    fireEvent.click(screen.getByRole('button', { name: /add row/i }));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('removing an agent', () => {
  it('removes the entry', () => {
    const { onChange } = renderEditor({
      routing: {
        mode: 'multi',
        unaddressed: 'current',
        agents: [
          { phrase: 'agent work', workspaceId: 'fw-work' },
          { phrase: 'agent personal', workspaceId: 'fw-personal' },
        ],
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Remove agent work' }));
    expect(onChange).toHaveBeenCalledWith({
      agents: [{ phrase: 'agent personal', workspaceId: 'fw-personal' }],
    });
  });

  it('removing the LAST agent returns to single mode rather than leaving multi empty', () => {
    // Multi mode with an empty roster cancels every turn it hears, and the
    // server refuses to store it. Falling back is the only coherent outcome.
    const { onChange } = renderEditor();
    fireEvent.click(screen.getByRole('button', { name: /remove/i }));
    expect(onChange).toHaveBeenCalledWith({ mode: 'single', agents: [] });
  });
});

describe('what each agent shows', () => {
  it('names the workspace, its harness and its directory -- what the turn will run as', () => {
    renderEditor();
    expect(screen.getByText(/work \(pi\) -- E:\/projects\/work/)).toBeTruthy();
  });

  it('shows the claude harness under the name the chat lanes use', () => {
    // workspaces.json stores "claude"; the lanes accept only "claude-code".
    // Showing the stored spelling would make the row disagree with the runtime.
    renderEditor({ routing: { mode: 'multi', unaddressed: 'current', agents: [{ phrase: 'agent personal', workspaceId: 'fw-personal' }] } });
    expect(screen.getByText(/personal \(claude code\)/)).toBeTruthy();
  });

  it('flags an entry whose workspace no longer exists', () => {
    // A dead id is a call phrase that cancels every turn it hears.
    renderEditor({ routing: { mode: 'multi', unaddressed: 'current', agents: [{ phrase: 'agent ghost', workspaceId: 'fw-gone' }] } });
    expect(screen.getByText(/missing|unknown/i)).toBeTruthy();
  });
});

// Chief (the General Manager) as a spoken destination, "agent chief"
// (docs/plans/2026-11-09-chief-general-routing.md). Like the main chat it names no
// workspace, so its row must never read as a missing one.
describe('the Chief target', () => {
  it('offers Chief in the workspace picker and creates the reserved entry', () => {
    const { onChange } = renderEditor({ routing: { mode: 'multi', unaddressed: 'current', agents: [] } });
    fireEvent.change(screen.getByPlaceholderText(/spoken phrase/i), { target: { value: 'agent chief' } });
    fireEvent.change(screen.getByLabelText(/workspace/i), { target: { value: 'manager' } });
    fireEvent.click(screen.getByRole('button', { name: /add row/i }));
    expect(onChange).toHaveBeenCalledWith({ agents: [{ phrase: 'agent chief', workspaceId: 'manager' }] });
  });

  it('renders the Chief row as Chief, never as a missing workspace', () => {
    renderEditor({ routing: { mode: 'multi', unaddressed: 'current', agents: [{ phrase: 'agent chief', workspaceId: 'manager' }] } });
    expect(screen.getByText(/routes work to every agent/i)).toBeTruthy();
    expect(screen.queryByText(/missing/i)).toBeNull();
  });
});

describe('the main-chat sentinel', () => {
  // Multi mode cancels every unaddressed turn by design, which made the main
  // chat unreachable by voice. The picker offers it as a routable destination
  // under the reserved id -- no workspace exists behind it, so the row must not
  // flag it as missing and shows no directory or harness.
  it('offers Main chat in the workspace picker and creates the sentinel entry', () => {
    const { onChange } = renderEditor({ routing: { mode: 'multi', unaddressed: 'current', agents: [] } });
    fireEvent.change(screen.getByPlaceholderText(/spoken phrase/i), { target: { value: 'agent chat' } });
    fireEvent.change(screen.getByLabelText(/workspace/i), { target: { value: MAIN_CHAT_WORKSPACE_ID } });
    fireEvent.click(screen.getByRole('button', { name: /add row/i }));

    expect(onChange).toHaveBeenCalledWith({
      agents: [{ phrase: 'agent chat', workspaceId: MAIN_CHAT_WORKSPACE_ID }],
    });
  });

  it('renders the sentinel row as the main chat, never as a missing workspace', () => {
    renderEditor({
      routing: { mode: 'multi', unaddressed: 'current', agents: [{ phrase: 'agent chat', workspaceId: MAIN_CHAT_WORKSPACE_ID }] },
    });
    expect(screen.getByText(/the shared chat panel/i)).toBeTruthy();
    expect(screen.queryByText(/missing/i)).toBeNull();
  });

  it('keeps the existing refusals for the sentinel -- a duplicate phrase is still refused', () => {
    const { onChange } = renderEditor({
      routing: { mode: 'multi', unaddressed: 'current', agents: [{ phrase: 'agent chat', workspaceId: MAIN_CHAT_WORKSPACE_ID }] },
    });
    fireEvent.change(screen.getByPlaceholderText(/spoken phrase/i), { target: { value: 'agent chat' } });
    fireEvent.change(screen.getByLabelText(/workspace/i), { target: { value: 'fw-work' } });
    fireEvent.click(screen.getByRole('button', { name: /add row/i }));

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText(/already/i)).toBeTruthy();
  });
});

describe('the action a row performs', () => {
  // One table, one slot: every spoken phrase is a row and every row carries an
  // action. Route sends the payload to a workspace, View only moves the chat
  // view, Dictate captures the payload without sending it anywhere.
  it('offers Route, View and Dictate on the draft row', () => {
    renderEditor({ routing: { mode: 'multi', unaddressed: 'current', agents: [] } });
    const select = screen.getByLabelText('Action');
    expect(within(select).getByRole('option', { name: 'Route' })).toBeTruthy();
    expect(within(select).getByRole('option', { name: 'View' })).toBeTruthy();
    expect(within(select).getByRole('option', { name: 'Dictate' })).toBeTruthy();
  });

  it('reads back an absent action as Route -- absence is a value, not an unset field', () => {
    // The 13 live entries carry no `action` and mean route. A control that
    // showed them blank would invite the user to "fix" a row that is correct.
    renderEditor();
    expect((screen.getByLabelText('Action for agent work') as HTMLSelectElement).value).toBe('route');
  });

  it('offers a one-click "Add terminal rows" that writes the six real rows', () => {
    const { onChange } = renderEditor({ routing: { mode: 'multi', unaddressed: 'current', agents: [] } });
    fireEvent.click(screen.getByRole('button', { name: /add terminal rows/i }));
    expect(onChange).toHaveBeenCalledWith({
      agents: [
        { phrase: 'terminal', action: 'terminal' },
        { phrase: 'run it', action: 'terminalRun' },
        { phrase: 'stop', action: 'stopAll' },
        { phrase: 'read it', action: 'terminalRead' },
        { phrase: 'switch terminal', action: 'terminalSelect' },
        { phrase: 'show terminal', action: 'terminalShow' },
      ],
    });
  });

  it('disables "Add terminal rows" when every row is already present', () => {
    renderEditor({
      routing: {
        mode: 'multi',
        unaddressed: 'current',
        agents: [
          { phrase: 'terminal', action: 'terminal' },
          { phrase: 'run it', action: 'terminalRun' },
          { phrase: 'stop', action: 'stopAll' },
          { phrase: 'read it', action: 'terminalRead' },
          { phrase: 'switch terminal', action: 'terminalSelect' },
          { phrase: 'show terminal', action: 'terminalShow' },
        ],
      },
    });
    expect(screen.getByRole('button', { name: /add terminal rows/i }).hasAttribute('disabled')).toBe(true);
  });

  it('changing a row action rewrites that row and leaves the rest alone', () => {
    const { onChange } = renderEditor({
      routing: {
        mode: 'multi',
        unaddressed: 'current',
        agents: [
          { phrase: 'agent work', workspaceId: 'fw-work' },
          { phrase: 'agent personal', workspaceId: 'fw-personal' },
        ],
      },
    });
    fireEvent.change(screen.getByLabelText('Action for agent work'), { target: { value: 'view' } });

    expect(onChange).toHaveBeenCalledWith({
      agents: [
        { phrase: 'agent work', workspaceId: 'fw-work', action: 'view' },
        { phrase: 'agent personal', workspaceId: 'fw-personal' },
      ],
    });
  });
});

describe('the workspace picker follows the action', () => {
  // A dictate row names no destination, and the server REFUSES one that carries
  // a workspaceId. A control whose capability is false is not rendered here --
  // the same rule the chat surfaces follow -- so it goes away rather than
  // greying out and leaving the user to guess whether the value still counts.
  it('shows the picker for Route and for View', () => {
    renderEditor({ routing: { mode: 'multi', unaddressed: 'current', agents: [] } });
    expect(screen.queryByLabelText('Workspace')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'view' } });
    expect(screen.queryByLabelText('Workspace')).toBeTruthy();
  });

  it('removes the picker for Dictate rather than disabling it', () => {
    renderEditor({ routing: { mode: 'multi', unaddressed: 'current', agents: [] } });
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'dictate' } });
    expect(screen.queryByLabelText('Workspace')).toBeNull();
  });

  it('removes the picker for every TERMINAL action -- they address the voice target, not a workspace', () => {
    renderEditor({ routing: { mode: 'multi', unaddressed: 'current', agents: [] } });
    for (const action of ['terminal', 'terminalRun', 'terminalStop', 'terminalRead', 'terminalSelect']) {
      fireEvent.change(screen.getByLabelText('Action'), { target: { value: action } });
      expect(screen.queryByLabelText('Workspace'), action).toBeNull();
    }
  });

  it('enables Add for a terminal row with no workspace chosen, and writes NO workspaceId key', () => {
    const { onChange } = renderEditor({ routing: { mode: 'multi', unaddressed: 'current', agents: [] } });
    fireEvent.change(screen.getByPlaceholderText(/spoken phrase/i), { target: { value: 'run it' } });
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'terminalRun' } });
    fireEvent.click(screen.getByRole('button', { name: /add row/i }));
    expect(onChange).toHaveBeenCalledWith({
      agents: [{ phrase: 'run it', action: 'terminalRun' }],
    });
    expect('workspaceId' in onChange.mock.calls[0][0].agents[0]).toBe(false);
  });

  it('enables Add for a dictate row with no workspace chosen', () => {
    // The workspace requirement is what makes Add clickable for a route row.
    // Left in place for dictate it would make a dictate row unaddable, which is
    // the built-capability-behind-a-wrong-control defect this repo repeats.
    renderEditor({ routing: { mode: 'multi', unaddressed: 'current', agents: [] } });
    fireEvent.change(screen.getByPlaceholderText(/spoken phrase/i), { target: { value: 'dictate' } });
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'dictate' } });
    expect(screen.getByRole('button', { name: /add row/i }).hasAttribute('disabled')).toBe(false);
  });

  it('adds a dictate row with NO workspaceId key at all', () => {
    // Not an empty string, not undefined-but-present: the server refuses a
    // dictate entry that carries the field, and JSON round-trips the key.
    const { onChange } = renderEditor({ routing: { mode: 'multi', unaddressed: 'current', agents: [] } });
    fireEvent.change(screen.getByPlaceholderText(/spoken phrase/i), { target: { value: 'dictate' } });
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'dictate' } });
    fireEvent.click(screen.getByRole('button', { name: /add row/i }));

    expect(onChange).toHaveBeenCalledTimes(1);
    const row = onChange.mock.calls[0][0].agents.at(-1);
    expect(row).toEqual({ phrase: 'dictate', action: 'dictate' });
    expect('workspaceId' in row).toBe(false);
  });
});

describe('the unaddressed policy', () => {
  // What happens to a turn that named no row. This control lives beside the
  // roster because the roster is what makes a turn addressable at all.
  it('words the choices as outcomes, not as enum names', () => {
    renderEditor();
    const select = screen.getByLabelText('Unaddressed turns');
    expect(within(select).getByRole('option', { name: 'Send to the chat on screen' })).toBeTruthy();
    expect(within(select).getByRole('option', { name: 'Cancel the turn' })).toBeTruthy();
  });

  it('shows the value the CONFIG holds, not one the control invented', () => {
    // A control displaying a value the saved config does not carry is the
    // defect this codebase reports most often, so the prop is the only source.
    renderEditor({
      routing: { mode: 'multi', unaddressed: 'cancel', agents: [{ phrase: 'agent work', workspaceId: 'fw-work' }] },
    });
    expect((screen.getByLabelText('Unaddressed turns') as HTMLSelectElement).value).toBe('cancel');
  });

  it('patches only the policy when it changes', () => {
    const { onChange } = renderEditor();
    fireEvent.change(screen.getByLabelText('Unaddressed turns'), { target: { value: 'cancel' } });
    expect(onChange).toHaveBeenCalledWith({ unaddressed: 'cancel' });
  });
});

describe('how far dictated text travels', () => {
  // `routing.systemPaste` shipped with no control at all, which is the defect
  // this codebase repeats most often: a fully-built capability behind a missing
  // switch. It lives beside the unaddressed policy because both answer "what
  // happens to the words after the turn ends" for a table that is otherwise all
  // about where a turn GOES.
  it('words the choices as outcomes, not as enum names', () => {
    renderEditor();
    const select = screen.getByLabelText('Dictated text');
    // Three options and no more: the vocabulary is core's `SYSTEM_PASTE_MODES`,
    // and a mode the server would refuse must not be offerable here.
    expect(within(select).getAllByRole('option')).toHaveLength(3);
    for (const option of within(select).getAllByRole('option')) {
      // 'off' / 'clipboard' / 'paste' say nothing about what the owner will
      // experience, and one of them presses keys on their PC.
      expect(option.textContent).not.toMatch(/^(off|clipboard|paste)$/i);
    }
    expect(within(select).getByRole('option', { name: /system clipboard/i })).toBeTruthy();
    expect(within(select).getByRole('option', { name: /paste/i })).toBeTruthy();
  });

  it('shows the value the CONFIG holds, not one the control invented', () => {
    renderEditor({
      routing: {
        mode: 'multi', unaddressed: 'current', systemPaste: 'paste',
        agents: [{ phrase: 'agent work', workspaceId: 'fw-work' }],
      },
    });
    expect((screen.getByLabelText('Dictated text') as HTMLSelectElement).value).toBe('paste');
  });

  it('reads an ABSENT mode as off, and stays CONTROLLED by the config', () => {
    // Every voice.json written before this field existed lacks it, and
    // `resolveSystemPasteMode` resolves absence to 'off' at the gate.
    //
    // THE SECOND HALF IS WHAT MAKES THIS TEST WORTH ANYTHING. Asserting the
    // value alone is vacuous: 'off' is also the FIRST option, so a select handed
    // `undefined` renders it too -- verified by deleting the default and
    // watching this test still pass. What an undefined value really does is make
    // the select UNCONTROLLED, and an uncontrolled one keeps whatever the user
    // picked even when the save never happened. So drive it without the parent
    // saving: a controlled select snaps back to the config's value, an
    // uncontrolled one sits there showing a mode this machine will not honour.
    renderEditor({
      routing: {
        mode: 'multi', unaddressed: 'current',
        agents: [{ phrase: 'agent work', workspaceId: 'fw-work' }],
      },
    });
    const select = screen.getByLabelText('Dictated text') as HTMLSelectElement;
    expect(select.value).toBe('off');
    fireEvent.change(select, { target: { value: 'paste' } });
    expect(select.value).toBe('off');
  });

  it('patches ALONE -- an undefined agents list would wipe the table', () => {
    // The server MERGES `routing`, so a patch carrying `agents: undefined`
    // leaves the roster alone, but one carrying `agents: []` erases it and then
    // 400s multi mode. The panel above keys on `patch.agents === undefined` to
    // tell those apart, so this control must send exactly one key.
    const { onChange } = renderEditor();
    fireEvent.change(screen.getByLabelText('Dictated text'), { target: { value: 'paste' } });
    expect(onChange).toHaveBeenCalledWith({ systemPaste: 'paste' });
  });

  it('says out loud that paste presses Ctrl+V into the focused window', () => {
    // The one thing the owner must not discover by surprise: this is a
    // synthetic keystroke into an application this app did not open and cannot
    // see, which may be a terminal.
    renderEditor();
    expect(screen.getByText(/ctrl\+v/i)).toBeTruthy();
    expect(screen.getByText(/focus/i)).toBeTruthy();
  });
});

describe('bulk-adding switch-to rows', () => {
  // Every phrase is a literal row -- there is no parameterized "switch to <any
  // agent>" and no match-time derivation -- so a view row per agent is typing
  // the user should not have to do. The button WRITES rows: after the click
  // they are ordinary entries, editable, deletable and collision-checked on PUT
  // exactly like a hand-typed one.
  it('writes a real view row for each rostered workspace', () => {
    const { onChange } = renderEditor();
    fireEvent.click(screen.getByRole('button', { name: /add switch-to rows/i }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({
      agents: [
        { phrase: 'agent work', workspaceId: 'fw-work' },
        { phrase: 'switch to work', workspaceId: 'fw-work', action: 'view' },
      ],
    });
  });

  it('adds nothing on a second click', () => {
    // The click is idempotent because a second copy of a phrase is a duplicate
    // the server would refuse, failing the whole save. Nothing to add means no
    // patch at all, so a pointless click does not mark the settings dirty.
    const { onChange } = renderEditor({
      routing: {
        mode: 'multi',
        unaddressed: 'current',
        agents: [
          { phrase: 'agent work', workspaceId: 'fw-work' },
          { phrase: 'switch to work', workspaceId: 'fw-work', action: 'view' },
        ],
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /add switch-to rows/i }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('skips a workspace whose generated phrase is already taken', () => {
    // One colliding row would make the server 400 the ENTIRE save, so the other
    // rows would be lost too. Skip the one, write the rest.
    const { onChange } = renderEditor({
      routing: {
        mode: 'multi',
        unaddressed: 'current',
        agents: [
          { phrase: 'agent work', workspaceId: 'fw-work' },
          { phrase: 'agent personal', workspaceId: 'fw-personal' },
          { phrase: 'switch to personal', workspaceId: 'fw-work' },
        ],
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /add switch-to rows/i }));

    expect(onChange).toHaveBeenCalledWith({
      agents: [
        { phrase: 'agent work', workspaceId: 'fw-work' },
        { phrase: 'agent personal', workspaceId: 'fw-personal' },
        { phrase: 'switch to personal', workspaceId: 'fw-work' },
        { phrase: 'switch to work', workspaceId: 'fw-work', action: 'view' },
      ],
    });
  });

  it('names the row after the WORKSPACE, never after the call phrase', () => {
    // A roster entry holds a phrase and a workspace id and no agent name, so
    // deriving "notes vault" from "agent nv" would mean stripping a head prefix
    // off the phrase -- the two-slot grammar this design superseded.
    const { onChange } = renderEditor({
      routing: { mode: 'multi', unaddressed: 'current', agents: [{ phrase: 'agent nv', workspaceId: 'fw-notes' }] },
      workspaces: [
        ...WORKSPACES,
        { id: 'fw-notes', name: 'Notes Vault', directory: 'E:/projects/notes', agent: 'pi' },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: /add switch-to rows/i }));

    expect(onChange).toHaveBeenCalledWith({
      agents: [
        { phrase: 'agent nv', workspaceId: 'fw-notes' },
        { phrase: 'switch to notes vault', workspaceId: 'fw-notes', action: 'view' },
      ],
    });
  });
});

describe('the main chat is bulk-addable too', () => {
  // THE MAIN CHAT WAS A ONE-WAY DOOR. `switchToRowsFor` iterated the WORKSPACE
  // REGISTRY, and the sentinel is not in it -- there is no `fw-*` behind it --
  // so the bulk add skipped it and no "switch to main chat" row could exist.
  // The owner could leave the shared panel by voice and never come back.
  const rosteredMain = {
    mode: 'multi' as const,
    unaddressed: 'current' as const,
    agents: [
      { phrase: 'agent chat', workspaceId: MAIN_CHAT_WORKSPACE_ID },
      { phrase: 'agent work', workspaceId: 'fw-work' },
    ],
  };

  it('writes a "switch to main chat" row when the sentinel is rostered', () => {
    const { onChange } = renderEditor({ routing: rosteredMain });
    fireEvent.click(screen.getByRole('button', { name: /add switch-to rows/i }));

    expect(onChange).toHaveBeenCalledWith({
      agents: [
        ...rosteredMain.agents,
        { phrase: 'switch to main chat', workspaceId: MAIN_CHAT_WORKSPACE_ID, action: 'view' },
        { phrase: 'switch to work', workspaceId: 'fw-work', action: 'view' },
      ],
    });
  });

  it('writes none when nothing points at the sentinel', () => {
    // The same rule every other row obeys: "switch to" is a companion for an
    // agent you have ALREADY rostered, not a way to mint phrases for things the
    // user never addressed. A main chat nobody can speak to needs no way back.
    const { onChange } = renderEditor();
    fireEvent.click(screen.getByRole('button', { name: /add switch-to rows/i }));

    const [patch] = onChange.mock.calls[0] as [{ agents: { phrase: string }[] }];
    expect(patch.agents.some((a) => a.phrase === 'switch to main chat')).toBe(false);
  });

  it('adds nothing on a second click', () => {
    // Idempotent for the reason the workspace rows are: a duplicate phrase is a
    // refusal that would 400 the WHOLE save, losing the rows beside it.
    const { onChange } = renderEditor({
      routing: {
        ...rosteredMain,
        agents: [
          ...rosteredMain.agents,
          { phrase: 'switch to main chat', workspaceId: MAIN_CHAT_WORKSPACE_ID, action: 'view' },
          { phrase: 'switch to work', workspaceId: 'fw-work', action: 'view' },
        ],
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /add switch-to rows/i }));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('the one-click dictate row', () => {
  // A PHRASE YOU MUST KNOW TO TYPE IS A PHRASE NOBODY TYPES. There was no
  // dictate row in the live table, so with `unaddressed: 'current'` every
  // "dictate, buy milk" matched nothing and became a FALLBACK SEND -- five of
  // them reached real agents in one hour, and the only signal was a beep.
  // Making the row one click is the reachable half of that fix.
  it('writes a dictate row carrying NO workspaceId key at all', () => {
    // Not an empty string and not a present-but-undefined key: the server
    // refuses a dictate row that HAS the key, and `'workspaceId' in row` reads
    // an undefined one as "there is one".
    const { onChange } = renderEditor();
    fireEvent.click(screen.getByRole('button', { name: /add a dictate row/i }));

    const [patch] = onChange.mock.calls[0] as [{ agents: Record<string, unknown>[] }];
    const added = patch.agents[patch.agents.length - 1];
    expect(added).toEqual({ phrase: 'dictate', action: 'dictate' });
    expect('workspaceId' in added).toBe(false);
  });

  it('is disabled once a dictate row exists, so a second click cannot 400 the save', () => {
    const { onChange } = renderEditor({
      routing: {
        mode: 'multi',
        unaddressed: 'current',
        agents: [
          { phrase: 'agent work', workspaceId: 'fw-work' },
          { phrase: 'dictate', action: 'dictate' },
        ],
      },
    });
    const button = screen.getByRole('button', { name: /add a dictate row/i });
    expect(button.hasAttribute('disabled')).toBe(true);
    fireEvent.click(button);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('is disabled when "dictate" would be refused as a PREFIX of an existing phrase', () => {
    // "dictate" heads "dictate notes", so the matcher could reach either and the
    // speaker cannot tell which they addressed. The server refuses the pair; the
    // button must not offer a click that loses the whole save.
    const { onChange } = renderEditor({
      routing: {
        mode: 'multi',
        unaddressed: 'current',
        agents: [
          { phrase: 'agent work', workspaceId: 'fw-work' },
          { phrase: 'dictate notes', action: 'dictate' },
        ],
      },
    });
    expect(screen.getByRole('button', { name: /add a dictate row/i }).hasAttribute('disabled')).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('the wake-phrase refusal', () => {
  // Saying "jarvis notes" to an armed detector fires the wake word inside the
  // turn that phrase is meant to address. The server already refuses it
  // (voice-cue-lint.js#wakePhraseIn), and a UI that accepts a config the server
  // rejects lies about what was saved.
  it('refuses a call phrase containing the wake phrase', () => {
    const { onChange } = renderEditor();
    fireEvent.change(screen.getByPlaceholderText(/spoken phrase/i), { target: { value: 'jarvis notes' } });
    fireEvent.change(screen.getByLabelText('Workspace'), { target: { value: 'fw-personal' } });

    expect(screen.getByText(/wake phrase/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /add row/i }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /add row/i }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('allows a phrase containing merely "hey"', () => {
    // "hey" alone is ordinary English and only the trained phrase is a self-wake
    // risk; refusing the bare word is a bug this project already shipped once.
    const { onChange } = renderEditor();
    fireEvent.change(screen.getByPlaceholderText(/spoken phrase/i), { target: { value: 'hey there notes' } });
    fireEvent.change(screen.getByLabelText('Workspace'), { target: { value: 'fw-personal' } });

    expect(screen.queryByText(/wake phrase/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /add row/i }));
    expect(onChange).toHaveBeenCalledWith({
      agents: [
        { phrase: 'agent work', workspaceId: 'fw-work' },
        { phrase: 'hey there notes', workspaceId: 'fw-personal' },
      ],
    });
  });
});

// Other spellings of a row's phrase -- the transcriber writes "Vilma" for
// "wilma" (2026-10-15). Edited per row, committed on blur or Enter.
describe('aliases', () => {
  const SAM_ROUTING = {
    mode: 'multi' as const,
    unaddressed: 'current' as const,
    agents: [{ phrase: 'agent wilma', workspaceId: 'fw-work', aliases: ['agent vilma'] }],
  };

  it('shows a row\'s aliases and stores an edit lowercased and trimmed', () => {
    const { onChange } = renderEditor({ routing: SAM_ROUTING });
    const input = screen.getByLabelText('Other spellings of agent wilma') as HTMLInputElement;
    expect(input.value).toBe('agent vilma');
    fireEvent.change(input, { target: { value: 'agent vilma,  Agent Sam ' } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledWith({
      agents: [{ phrase: 'agent wilma', workspaceId: 'fw-work', aliases: ['agent vilma', 'agent sam'] }],
    });
  });

  it('clearing the field removes the aliases key', () => {
    const { onChange } = renderEditor({ routing: SAM_ROUTING });
    const input = screen.getByLabelText('Other spellings of agent wilma');
    fireEvent.change(input, { target: { value: '  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith({ agents: [{ phrase: 'agent wilma', workspaceId: 'fw-work' }] });
  });

  it('refuses an alias that duplicates another row, and says why', () => {
    const { onChange } = renderEditor({
      routing: {
        ...SAM_ROUTING,
        agents: [...SAM_ROUTING.agents, { phrase: 'agent bob', workspaceId: 'fw-personal' }],
      },
    });
    const input = screen.getByLabelText('Other spellings of agent wilma');
    fireEvent.change(input, { target: { value: 'agent bob' } });
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText(/already a call phrase/i)).toBeTruthy();
  });

  it('refuses an alias equal to its own row phrase', () => {
    const { onChange } = renderEditor({ routing: SAM_ROUTING });
    const input = screen.getByLabelText('Other spellings of agent wilma');
    fireEvent.change(input, { target: { value: 'agent wilma' } });
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText(/already a call phrase/i)).toBeTruthy();
  });

  it('refuses an alias that contains an end phrase', () => {
    const { onChange } = renderEditor({ routing: SAM_ROUTING });
    const input = screen.getByLabelText('Other spellings of agent wilma');
    fireEvent.change(input, { target: { value: 'agent send it' } });
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText(/end phrase/i)).toBeTruthy();
  });

  it('refuses an alias that says the wake phrase', () => {
    const { onChange } = renderEditor({ routing: SAM_ROUTING });
    const input = screen.getByLabelText('Other spellings of agent wilma');
    fireEvent.change(input, { target: { value: 'hey jarvis notes' } });
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText(/wake phrase/i)).toBeTruthy();
  });

  it('a new row phrase equal to an existing ALIAS is refused', () => {
    const { onChange } = renderEditor({ routing: SAM_ROUTING });
    fireEvent.change(screen.getByPlaceholderText(/spoken phrase/i), { target: { value: 'agent vilma' } });
    fireEvent.change(screen.getByLabelText(/^workspace/i), { target: { value: 'fw-personal' } });
    fireEvent.click(screen.getByRole('button', { name: /add row/i }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText(/already a call phrase/i)).toBeTruthy();
  });

  it('a valid edit keeps the typed value while the save is pending, then shows the stored one', () => {
    // The save is not optimistic: the routing prop only changes when the server
    // answers. Re-seeding the field on commit would flash the OLD stored value
    // for that whole round trip.
    const props = {
      routing: { ...SAM_ROUTING, systemPaste: 'off' as const },
      workspaces: WORKSPACES,
      endPhrases: ['send it'],
      wakePhrases: ['hey jarvis', 'jarvis'],
      onChange: vi.fn(),
    };
    const { rerender } = render(<VoiceRosterEditor {...props} />);
    const label = 'Other spellings of agent wilma';
    fireEvent.change(screen.getByLabelText(label), { target: { value: 'agent sam' } });
    fireEvent.blur(screen.getByLabelText(label));
    expect(props.onChange).toHaveBeenCalledTimes(1);
    expect((screen.getByLabelText(label) as HTMLInputElement).value).toBe('agent sam');
    const saved = { ...props.routing, agents: [{ ...props.routing.agents[0], aliases: ['agent sam', 'agent wall myra'] }] };
    rerender(<VoiceRosterEditor {...props} routing={saved} />);
    expect((screen.getByLabelText(label) as HTMLInputElement).value).toBe('agent sam, agent wall myra');
  });

  it('changing a row\'s action keeps its aliases', () => {
    const { onChange } = renderEditor({ routing: SAM_ROUTING });
    fireEvent.change(screen.getByLabelText('Action for agent wilma'), { target: { value: 'view' } });
    expect(onChange).toHaveBeenCalledWith({
      agents: [{ phrase: 'agent wilma', workspaceId: 'fw-work', action: 'view', aliases: ['agent vilma'] }],
    });
  });
});

describe('grouping by destination', () => {
  const ROWS = [
    { phrase: 'dictate', action: 'dictate' as const },
    { phrase: 'agent work', workspaceId: 'fw-work' },
    { phrase: 'switch to work', action: 'view' as const, workspaceId: 'fw-work' },
    { phrase: 'agent main', workspaceId: MAIN_CHAT_WORKSPACE_ID },
    { phrase: 'agent personal', workspaceId: 'fw-personal', aliases: ['agent persinal'] },
    { phrase: 'agent ghost', workspaceId: 'fw-gone' },
  ];
  function renderGrouped() {
    return renderEditor({
      routing: { mode: 'multi', unaddressed: 'current', systemPaste: 'off', agents: ROWS },
    });
  }

  it('orders Main chat, then workspaces alphabetically, then Commands', () => {
    renderGrouped();
    const keys = Array.from(document.querySelectorAll('[data-group]')).map(
      (el) => el.querySelector('span')?.textContent,
    );
    expect(keys).toEqual(['Main chat', 'fw-gone', 'personal', 'work', 'Commands']);
  });

  it('puts each row under its own header with a row count', () => {
    renderGrouped();
    const work = document.querySelector('[data-group="ws:fw-work"]') as HTMLElement;
    expect(within(work).getByLabelText('Action for agent work')).toBeTruthy();
    expect(within(work).getByLabelText('Action for switch to work')).toBeTruthy();
    expect(within(work).queryByLabelText('Action for agent personal')).toBeNull();
    expect(within(work).getByText('2')).toBeTruthy();
    const cmds = document.querySelector('[data-group="@commands"]') as HTMLElement;
    expect(within(cmds).getByLabelText('Action for dictate')).toBeTruthy();
  });

  it('says the destination once per group, not once per row', () => {
    renderGrouped();
    expect(screen.getAllByText(/work \(pi\) -- E:\/projects\/work/)).toHaveLength(1);
  });

  it('keeps the missing-workspace warning visible on the group header', () => {
    renderGrouped();
    const ghost = document.querySelector('[data-group="ws:fw-gone"]') as HTMLElement;
    expect(within(ghost).getByText(/missing workspace fw-gone/)).toBeTruthy();
  });
});

describe('filtering the roster', () => {
  const ROWS = [
    { phrase: 'agent work', workspaceId: 'fw-work' },
    { phrase: 'agent personal', workspaceId: 'fw-personal', aliases: ['agent persinal'] },
    { phrase: 'dictate', action: 'dictate' as const },
  ];
  function renderFilterable() {
    renderEditor({
      routing: { mode: 'multi', unaddressed: 'current', systemPaste: 'off', agents: ROWS },
    });
    return screen.getByLabelText('Filter agent phrases') as HTMLInputElement;
  }

  it('shows every row and the total with an empty filter', () => {
    renderFilterable();
    expect(screen.getByText('3 phrases')).toBeTruthy();
    expect(screen.getByPlaceholderText('Filter phrases or workspaces')).toBeTruthy();
  });

  it('narrows by phrase, case-insensitively', () => {
    const box = renderFilterable();
    fireEvent.change(box, { target: { value: 'DICT' } });
    expect(screen.getByLabelText('Action for dictate')).toBeTruthy();
    expect(screen.queryByLabelText('Action for agent work')).toBeNull();
    expect(screen.getByText('1 of 3 phrases')).toBeTruthy();
  });

  it('narrows by alias', () => {
    const box = renderFilterable();
    fireEvent.change(box, { target: { value: 'persinal' } });
    expect(screen.getByLabelText('Action for agent personal')).toBeTruthy();
    expect(screen.queryByLabelText('Action for agent work')).toBeNull();
  });

  it('narrows by workspace name, keeping that whole group', () => {
    const box = renderFilterable();
    fireEvent.change(box, { target: { value: 'work' } });
    expect(screen.getByLabelText('Action for agent work')).toBeTruthy();
    expect(screen.queryByLabelText('Action for agent personal')).toBeNull();
  });

  it('shows a short empty line when nothing matches', () => {
    const box = renderFilterable();
    fireEvent.change(box, { target: { value: 'zzzz' } });
    expect(screen.getByText(/no phrases match/i)).toBeTruthy();
    expect(screen.queryByLabelText('Action for agent work')).toBeNull();
  });
});
