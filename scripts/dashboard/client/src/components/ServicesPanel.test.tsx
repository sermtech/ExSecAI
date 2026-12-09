// @vitest-environment jsdom
/**
 * Service rows follow the row-with-overflow pattern (design P3, mock section 2):
 * ONE visible primary -- Stop while running, Start while stopped -- and every
 * other action behind "...". The old row drew Restart, Stop, an auto-start
 * lightning toggle, Edit and Delete side by side; the last three were
 * opacity-0 until hover, i.e. unreachable by a finger.
 *
 * The lightning was the auto-start-on-boot toggle. Its ON state was carried by
 * an accent-coloured icon alone; it is now said in words in the row subtitle.
 */
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import type { ReactElement } from 'react';
import { render, screen, cleanup, fireEvent, within, waitFor } from '@testing-library/react';
import ServicesPanel from './ServicesPanel';
import { ConfirmContext } from '../contexts/confirm-context-value';
import { installMatchMedia } from '../test-utils/chat-surface-fixtures';
import type { CommandStatus } from '../lib/types';

installMatchMedia();
const scrollIntoView = vi.fn();
Element.prototype.scrollIntoView = scrollIntoView;

const mut = () => ({ mutate: vi.fn(), isPending: false, variables: undefined as unknown });
const m = {
  start: mut(), stop: mut(), restart: mut(), create: mut(), update: mut(), del: mut(),
};
let commands: CommandStatus[] = [];
const showToast = vi.fn();

let commandsError = false;
vi.mock('../hooks/useCommands', () => ({
  useCommands: () => (commandsError
    ? { data: undefined, isLoading: false, isError: true }
    : { data: commands, isLoading: false, isError: false }),
  useStartCommand: () => m.start,
  useStopCommand: () => m.stop,
  useRestartCommand: () => m.restart,
  useCreateCommand: () => m.create,
  useUpdateCommand: () => m.update,
  useDeleteCommand: () => m.del,
}));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast }) }));

const RUNNING: CommandStatus = {
  id: 'ocb', name: 'OCBridge', bat: 'E:\\ocb\\start.bat', autoStart: true,
  running: true, pid: 4242, adopted: false,
};
const STOPPED: CommandStatus = {
  id: 'allbot', name: 'AllBot', bat: 'E:\\mybot\\run.bat', autoStart: false,
  running: false, pid: null, adopted: false,
};

let confirmAnswer = true;
// The row tests open the list the way the header's status panel does
// (`/bench?services=open` -> an open request); the summary tests render it closed.
const renderPanel = (openRequest: string | null = 'open') => render(
  <ConfirmContext.Provider value={async () => confirmAnswer}>
    <ServicesPanel openRequest={openRequest} />
  </ConfirmContext.Provider>,
);

/** The row: the nearest ancestor of the name that also holds that row's "..." trigger. */
const row = (name: string) => {
  let el: HTMLElement | null = screen.getByText(name);
  while (el && !within(el).queryByRole('button', { name: `More actions for ${name}` })) el = el.parentElement;
  if (!el) throw new Error(`no row for ${name}`);
  return el;
};
const openMenu = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name: `More actions for ${name}` }));
  return await screen.findByRole('menu');
};
const menuItems = async (name: string) =>
  within(await openMenu(name)).getAllByRole('menuitem').map(el => el.textContent);

beforeEach(() => {
  commands = [RUNNING, STOPPED];
  commandsError = false;
  installMatchMedia(false);
  confirmAnswer = true;
  for (const k of Object.values(m)) { k.mutate.mockReset(); k.isPending = false; k.variables = undefined; }
  showToast.mockReset();
  scrollIntoView.mockReset();
});
afterEach(cleanup);

/**
 * Home > System > Services is ONE collapsed row (calm redesign, 2026-10-27):
 * dots plus "N running, M stopped", expanding in place to the full list with
 * every control the panel had. `id="services"` is the anchor the header's
 * status panel links to as `/bench?services=open`, which opens it and scrolls to it.
 */
describe('ServicesPanel summary row', () => {
  const summary = () => screen.getByRole('button', { name: /Services/ });

  it('starts collapsed and says how many run and how many are stopped', () => {
    const { container } = renderPanel(null);
    expect(summary().getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('1 running, 1 stopped')).toBeTruthy();
    expect(screen.queryByText('OCBridge')).toBeNull();
    expect(container.querySelector('#services')).not.toBeNull();
  });

  it('expands in place to every service, with Add', () => {
    renderPanel(null);
    fireEvent.click(summary());
    expect(summary().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('OCBridge')).toBeTruthy();
    expect(screen.getByText('AllBot')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add service' })).toBeTruthy();
  });

  it('an open request opens it and scrolls it into view; a new request does it again', () => {
    const wrap = (req: string | null): ReactElement => (
      <ConfirmContext.Provider value={async () => true}><ServicesPanel openRequest={req} /></ConfirmContext.Provider>
    );
    const { rerender } = render(wrap('k1'));
    expect(summary().getAttribute('aria-expanded')).toBe('true');
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    fireEvent.click(summary());
    expect(summary().getAttribute('aria-expanded')).toBe('false');
    rerender(wrap('k2'));
    expect(summary().getAttribute('aria-expanded')).toBe('true');
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it('Stop is a neutral button, not a red one on every row', () => {
    renderPanel();
    const stop = within(row('OCBridge')).getByRole('button', { name: 'Stop' });
    expect(stop.className).not.toMatch(/text-err/);
  });
});

describe('ServicesPanel rows', () => {
  it('a running service shows Stop as its only visible action', () => {
    renderPanel();
    const buttons = within(row('OCBridge')).getAllByRole('button').map(b => b.getAttribute('aria-label') ?? b.textContent);
    expect(buttons).toEqual(['Stop', 'More actions for OCBridge']);
  });

  it('a stopped service shows Start as its only visible action', () => {
    renderPanel();
    const buttons = within(row('AllBot')).getAllByRole('button').map(b => b.getAttribute('aria-label') ?? b.textContent);
    expect(buttons).toEqual(['Start', 'More actions for AllBot']);
  });

  it('Stop and Start call their mutations with the service id', () => {
    renderPanel();
    fireEvent.click(within(row('OCBridge')).getByRole('button', { name: 'Stop' }));
    fireEvent.click(within(row('AllBot')).getByRole('button', { name: 'Start' }));
    expect(m.stop.mutate).toHaveBeenCalledWith('ocb');
    expect(m.start.mutate).toHaveBeenCalledWith('allbot');
  });

  it('the running overflow holds Restart, the auto-start toggle, Edit and Delete', async () => {
    renderPanel();
    expect(await menuItems('OCBridge')).toEqual(['Restart', 'Turn off auto-start on boot', 'Edit', 'Delete']);
  });

  it('the stopped overflow has no Restart and offers to turn auto-start on', async () => {
    renderPanel();
    expect(await menuItems('AllBot')).toEqual(['Turn on auto-start on boot', 'Edit', 'Delete']);
  });

  it('Restart from the menu calls the restart mutation', async () => {
    renderPanel();
    fireEvent.click(within(await openMenu('OCBridge')).getByRole('menuitem', { name: 'Restart' }));
    expect(m.restart.mutate).toHaveBeenCalledWith('ocb');
  });

  it('the auto-start item resends the definition with autoStart flipped', async () => {
    renderPanel();
    fireEvent.click(within(await openMenu('AllBot')).getByRole('menuitem', { name: 'Turn on auto-start on boot' }));
    expect(m.update.mutate).toHaveBeenCalledWith({
      id: 'allbot', def: { name: 'AllBot', bat: 'E:\\mybot\\run.bat', autoStart: true },
    });
  });

  it('says auto-start in words, not by icon colour alone', () => {
    renderPanel();
    expect(within(row('OCBridge')).getByText(/auto-start/i)).toBeTruthy();
    expect(within(row('AllBot')).queryByText(/auto-start/i)).toBeNull();
  });

  it('while an action is in flight the primary is busy and Restart is disabled', async () => {
    m.restart.isPending = true; m.restart.variables = 'ocb';
    renderPanel();
    const stop = within(row('OCBridge')).getByRole('button', { name: 'Stop' }) as HTMLButtonElement;
    expect(stop.disabled).toBe(true);
    expect(stop.getAttribute('aria-busy')).toBe('true');
    // DropdownMenu gives role=menuitem only to ENABLED items, so a disabled one is a plain button.
    const restart = within(await openMenu('OCBridge')).getByRole('button', { name: 'Restart' }) as HTMLButtonElement;
    expect(restart.disabled).toBe(true);
  });

  it('Delete on a running service refuses with a toast and deletes nothing', async () => {
    renderPanel();
    fireEvent.click(within(await openMenu('OCBridge')).getByRole('menuitem', { name: 'Delete' }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('error', 'Stop the service before deleting it.'));
    expect(m.del.mutate).not.toHaveBeenCalled();
  });

  it('Delete on a stopped service confirms, then deletes', async () => {
    renderPanel();
    fireEvent.click(within(await openMenu('AllBot')).getByRole('menuitem', { name: 'Delete' }));
    await waitFor(() => expect(m.del.mutate).toHaveBeenCalledWith('allbot'));
  });

  it('Edit opens the editor filled with the service', async () => {
    renderPanel();
    fireEvent.click(within(await openMenu('AllBot')).getByRole('menuitem', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit service' });
    expect((within(dialog).getByLabelText('Name') as HTMLInputElement).value).toBe('AllBot');
    expect((within(dialog).getByLabelText('.bat path') as HTMLInputElement).value).toBe('E:\\mybot\\run.bat');
  });

  it('auto-start in the editor is a touch checkbox whose state reaches the save', async () => {
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Add service' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add service' });
    fireEvent.change(within(dialog).getByLabelText('.bat path'), { target: { value: 'C:\\x\\myapp.bat' } });
    const box = within(dialog).getByRole('checkbox', { name: /Auto-start on boot/ });
    expect(box.tagName).toBe('BUTTON'); // ui/TouchCheckbox, not a 13px native box
    expect(box.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(box);
    expect(box.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(m.create.mutate).toHaveBeenCalledWith(
      { name: 'myapp', bat: 'C:\\x\\myapp.bat', autoStart: true },
      expect.anything(),
    );
  });

  it('Add opens an empty editor and saves through create', async () => {
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Add service' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add service' });
    fireEvent.change(within(dialog).getByLabelText('.bat path'), { target: { value: 'C:\\x\\myapp.bat' } });
    // The name is derived from the .bat basename while it is still empty.
    expect((within(dialog).getByLabelText('Name') as HTMLInputElement).value).toBe('myapp');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(m.create.mutate).toHaveBeenCalledWith(
      { name: 'myapp', bat: 'C:\\x\\myapp.bat', autoStart: false },
      expect.anything(),
    );
  });
});

/**
 * Calm-test fixes (2026-10-27): one noun ("service") everywhere and no "Click"
 * on a phone (HOME-11); a failed load is said, never "No services yet"
 * (HOME-01); the editor focuses its first field and is a bottom sheet below lg
 * (HOME-13).
 */
describe('ServicesPanel words, failure and editor', () => {
  it('a failed load says it could not load, not that there are no services', () => {
    commandsError = true;
    renderPanel(null);
    expect(screen.getByText("Couldn't load services")).toBeTruthy();
    expect(screen.queryByText('No services yet')).toBeNull();
  });

  it('an empty list says "service" and never "Click"', () => {
    commands = [];
    renderPanel();
    expect(screen.getAllByText(/No services yet/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/command/i)).toBeNull();
    expect(screen.queryByText(/click/i)).toBeNull();
  });

  it('row subtitles are short words joined by a middle dot', () => {
    renderPanel();
    expect(within(row('OCBridge')).getByText('running \u00b7 pid 4242 \u00b7 auto-start')).toBeTruthy();
    expect(within(row('AllBot')).getByText('stopped')).toBeTruthy();
  });

  it('the row menu is wide enough for "Turn off auto-start on boot"', async () => {
    renderPanel();
    expect((await openMenu('OCBridge')).className).toMatch(/\bw-60\b/);
  });

  it('the editor puts the caret in its first field, not on Close', async () => {
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Add service' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add service' });
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByLabelText('.bat path')));
  });

  it('below lg the editor is a bottom sheet with the same fields, and still focuses the first one', async () => {
    installMatchMedia(true);
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Add service' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add service' });
    expect(within(dialog).getByTestId('bottom-sheet-body')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Close' })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByLabelText('.bat path')));
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeTruthy();
  });
});
