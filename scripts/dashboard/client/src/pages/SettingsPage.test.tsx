// @vitest-environment jsdom
/**
 * /settings. P3 of the design system pinned the names and label wiring of every
 * control; the calm redesign (2026-10-27) replaced the three tabs with a section
 * nav (desktop) and a grouped list that pushes sections (phone), so these tests
 * reach a control by opening its section -- `/settings?section=<id>`, the deep
 * link the /more page uses -- and still assert the same names and behaviour.
 *
 * Gap fixes pinned here: Telegram saves from its own section (the header Save is
 * gone), "Insights per prompt" saves through the self_evolution object, and the
 * four sections that used to render under every tab are sections of their own.
 *
 * Shared children this page does not own (ModelPicker, ClaudeCodeModelInput,
 * MemorySyncSection) and the heavy self-contained cards are stubbed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, cleanup, fireEvent, within, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, RouterProvider, createMemoryRouter, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import SettingsPage from './SettingsPage';
import { ConfirmProvider } from '../contexts/ConfirmContext';
import { SETTINGS_ENTRIES, SETTINGS_SECTIONS } from '../components/settings/settingsIndex';

// Each test renders a large page. Alone that is ~1s; inside the full parallel
// suite some crossed vitest's 5s default (measured 2026-10-19). The limit was
// never the contract -- same call as style-contract.test.ts.
vi.setConfig({ testTimeout: 20000 });

const api = vi.hoisted(() => ({
  fetchTelegramConfig: vi.fn(),
  updateTelegramConfig: vi.fn(),
  testTelegramConnection: vi.fn(),
  fetchWhatsAppConfig: vi.fn(),
  updateWhatsAppConfig: vi.fn(),
  testWhatsAppConnection: vi.fn(),
  fetchSettings: vi.fn(),
  updateSettings: vi.fn(),
  fetchHeartbeatConfig: vi.fn(),
  updateHeartbeatConfig: vi.fn(),
  fetchThinkingLevel: vi.fn(),
  updateThinkingLevel: vi.fn(),
  fetchWhatsAppPairing: vi.fn(),
  startWhatsAppPairing: vi.fn(),
  cancelWhatsAppPairing: vi.fn(),
  fetchMemorySyncStatus: vi.fn(),
  fetchWakeState: vi.fn(async () => []),
  changeAgentWake: vi.fn(),
}));
vi.mock('../lib/api', () => api);
// Settings > Home reads its form's seed from GET /api/home (hooks/useHome.ts), not the
// barrel above. Unmocked, jsdom's failing fetch left the section's skeleton up long
// enough under a loaded suite to break renderAt's "no skeleton" wait.
// Settings > Chat reads the Bible catalog from GET /api/verses/catalog, outside the
// barrel; unmocked, its skeleton never clears and renderAt's wait fails.
vi.mock('../lib/api/verses', () => ({
  fetchVerseCatalog: vi.fn(async () => ({
    books: [{ code: 'PRO', name: 'Proverbs' }, { code: 'ECC', name: 'Ecclesiastes' }],
    translations: [{ id: 'BSB', short: 'BSB', label: 'Berean Standard Bible (BSB)' }],
    presets: [{ id: 'proverbs-ecclesiastes', label: 'Proverbs and Ecclesiastes', books: ['PRO', 'ECC'] }],
  })),
  fetchRandomVerse: vi.fn(),
}));
vi.mock('../lib/api/home', () => ({
  fetchHome: vi.fn(async () => ({
    settings: {
      googleRefreshAt: '06:00', accounts: null,
      weather: { enabled: true, mode: 'last', lat: null, lon: null, label: null, units: 'F' },
      tasks: { lists: [], overdueDays: 30, includeUndated: true }, todos: { cli: null },
      panels: [{ id: 'agenda', visible: true, rows: 6 }, { id: 'mail', visible: true, rows: 3 }],
    },
    google: { accounts: [{ email: 'me@x.com', label: 'Personal', asOf: null, error: null }], taskLists: [{ account: 'me@x.com', id: 'L1', title: 'My tasks' }] },
  })),
  saveHomeSettings: vi.fn(),
}));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../hooks/useModels', () => ({
  useModels: () => ({ models: [], isLoading: false, refresh: vi.fn(), isRefreshing: false, lastRefresh: null, refreshError: null }),
}));
vi.mock('../components/ThemePicker', () => ({ default: () => <div>themes</div> }));
vi.mock('../components/VoiceSettingsCard', () => ({
  default: () => (
    <section id="settings-sec-voice" data-setting="voice-stub">
      <h2>Voice</h2>
      <a href="/voice-diagnostics">Voice diagnostics</a>
    </section>
  ),
  VOICE_PARAM: 'voice',
}));
vi.mock('../components/LogViewer', () => ({ default: () => <div>logs</div> }));
vi.mock('../components/MemorySyncControl', () => ({
  MemorySyncSection: () => <div data-setting="memorySync">memory sync</div>,
}));
vi.mock('../components/ChatActivitySaveCard', () => ({
  default: () => <div data-setting="chatActivity">chat activity</div>,
}));
// A stand-in that can pick: one button choosing one model.
vi.mock('../components/ModelPicker', () => ({
  default: ({ onChange }: { onChange: (spec: string | null) => void }) => (
    <button type="button" onClick={() => onChange('prov/picked-model')}>Pick a model</button>
  ),
}));
vi.mock('../components/ClaudeCodeModelInput', () => ({ default: () => <div>claude code model</div> }));

let compact = false;
function setViewport(isCompact: boolean) {
  compact = isCompact;
  window.matchMedia = vi.fn().mockImplementation((q: string) => ({
    matches: compact, media: q, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location">{loc.pathname}{loc.search}</div>;
}

// A DATA router, as the app's: the page's leave guard is a router blocker.
let router: ReturnType<typeof createMemoryRouter>;
function wrap(children: ReactNode, url: string | string[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const entries = Array.isArray(url) ? url : [url];
  router = createMemoryRouter([
    { path: '/settings', element: <>{children}<LocationProbe /><Link to="/tasks">Go to tasks</Link></> },
    { path: '/tasks', element: <><h1>Tasks page</h1><LocationProbe /></> },
  ], { initialEntries: entries, initialIndex: entries.length - 1 });
  return (
    <QueryClientProvider client={qc}>
      <ConfirmProvider>
        <RouterProvider router={router} />
      </ConfirmProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  setViewport(false);
  api.fetchTelegramConfig.mockResolvedValue({
    enabled: true, bot_token: 'tok', allowed_user_ids: [111], send_typing_action: true,
    groups: { allowlist: [-100], settings: { '-100': { enabled: true, requireMention: true, name: 'Team' } } },
  });
  api.updateTelegramConfig.mockResolvedValue({ ok: true });
  api.fetchWhatsAppConfig.mockResolvedValue({
    enabled: false, session_path: 'CONFIG/whatsapp-session', allowed_user_ids: ['15551234567'], send_typing_action: true,
    groups: { allowlist: ['1@g.us'], settings: { '1@g.us': { enabled: true, requireMention: false, name: 'Fam' } } },
    notifications: { enabled: true, default_chat_id: null, notify_on_task_complete: false, notify_on_task_failure: true, notify_priorities: ['High'], rate_limit_per_minute: 30 },
  });
  api.fetchSettings.mockResolvedValue({
    daily_cost_budget_enabled: true, daily_cost_budget_usd: 10, max_concurrent_tasks_enabled: true, max_concurrent_tasks: 1,
    lock_ttl_seconds: 300, max_parallel_chats: 4, factory_enable_skill_extraction: true,
    evaluation_skip_keywords: ['draft'], subagents_enabled: true, factory_enable_model_per_role: false,
    knowledge_graph: { enabled: true },
    self_evolution: { enabled: true, max_insights: 77, insight_injection_max_results: 5 },
    chat_verses: { enabled: true, books: ['PRO', 'ECC'], translation: 'BSB' },
  });
  api.updateSettings.mockResolvedValue({ ok: true });
  api.fetchHeartbeatConfig.mockResolvedValue({
    enabled: true, interval_minutes: 30, active_hours_start: '07:00', active_hours_end: '20:00', active_days: ['Mon'], status: 'Completed', lastRun: null,
  });
  api.fetchThinkingLevel.mockResolvedValue({ level: 'medium', available: ['off', 'medium', 'high'] });
  api.fetchMemorySyncStatus.mockResolvedValue({ autoSyncEnabled: true, syncing: false, watcherActive: true, lastSyncCompletedAt: 0, filesIndexed: 3 });
  api.fetchWhatsAppPairing.mockResolvedValue({ status: 'idle', view: { headline: 'Not linked', detail: '', tone: 'muted' } });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const CONTROL_ROLES = ['button', 'switch', 'checkbox', 'radio', 'textbox', 'spinbutton', 'combobox', 'slider', 'link', 'searchbox'] as const;

function unnamedControls(): string[] {
  const out: string[] = [];
  for (const role of CONTROL_ROLES) {
    // testing-library computes the accessible name; anything that matches the
    // role but not "the role with a non-blank name" is unnamed.
    const named = new Set(screen.queryAllByRole(role, { name: /\S/ }));
    for (const el of screen.queryAllByRole(role)) {
      if (!named.has(el)) out.push(`${role}: ${el.outerHTML.slice(0, 120)}`);
    }
  }
  return out;
}

async function renderAt(url: string | string[] = '/settings') {
  render(wrap(<SettingsPage />, url));
  // The loading state has the same h1 over a skeleton; wait for the page.
  await waitFor(() => expect(document.querySelector('.skeleton')).toBeNull());
}

/** Desktop: open a section from the nav, as a user does. */
async function openSection(name: string) {
  const nav = screen.getByRole('navigation', { name: 'Settings sections' });
  fireEvent.click(within(nav).getByRole('link', { name: new RegExp(`^${name}`) }));
}

describe('SettingsPage -- every control has a name (P3)', () => {
  for (const s of SETTINGS_SECTIONS) {
    it(`section ${s.id}`, async () => {
      await renderAt(`/settings?section=${s.id}`);
      await screen.findByRole('heading', { name: s.label });
      expect(unnamedControls()).toEqual([]);
    });
  }
});

describe('SettingsPage -- labels point at their controls', () => {
  it('wires the General group fields by label', async () => {
    await renderAt('/settings?section=budget');
    await screen.findByText('draft');
    expect(screen.getByLabelText('Budget amount (USD)')).toBeTruthy();
    expect(screen.getByLabelText('Check every (minutes)')).toBeTruthy();
    expect(screen.getByLabelText('Active hours start')).toBeTruthy();
    expect(screen.getByLabelText('Active hours end')).toBeTruthy();
    expect(screen.getByLabelText('Parallel workspace threads')).toBeTruthy();
    expect(screen.getByLabelText('Per-task lock TTL (seconds)')).toBeTruthy();
    expect(screen.getByLabelText('Keep recent tokens after compaction')).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Thinking level' })).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Compact at % of context window' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Skip evaluation keywords' })).toBeTruthy();
    expect(screen.getByRole('spinbutton', { name: 'Insights per prompt' })).toBeTruthy();
  });

  it('wires the Agents and tools fields by label', async () => {
    await renderAt('/settings?section=subagents');
    await screen.findByRole('heading', { name: 'Subagent spawning' });
    expect(screen.getByLabelText('Max subagents')).toBeTruthy();
    expect(screen.getByLabelText('Reflection timeout (ms)')).toBeTruthy();
    expect(screen.getByRole('combobox', { name: /Extraction on sync/ })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: /Reflect min priority/ })).toBeTruthy();
  });

  it('wires the Channels fields by label', async () => {
    await renderAt('/settings?section=telegram');
    await screen.findByText('111');
    expect(screen.getByLabelText('Bot token')).toBeTruthy();
    expect(screen.getByLabelText('Session path')).toBeTruthy();
    expect(screen.getByLabelText('Send rate limit (per minute)')).toBeTruthy();
    expect(screen.getByLabelText('Default chat ID')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: /Let the agent read my WhatsApp/ })).toBeTruthy();
  });
});

describe('SettingsPage -- formerly unnamed buttons, behaviour unchanged', () => {
  it('removes a context-profile file by name', async () => {
    await renderAt('/settings?section=context');
    fireEvent.click(await screen.findByRole('button', { name: 'Remove MEMORY/core.md from the full profile' }));
    expect(screen.queryByText('MEMORY/core.md')).toBeNull();
  });

  it('removes a skip keyword by name', async () => {
    await renderAt('/settings?section=evaluation');
    fireEvent.click(await screen.findByRole('button', { name: 'Remove keyword draft' }));
    expect(screen.queryByText('draft')).toBeNull();
  });

  it('reveals the bot token and removes a Telegram user and group by name', async () => {
    await renderAt('/settings?section=telegram');
    await screen.findByText('111');
    const token = screen.getByLabelText('Bot token') as HTMLInputElement;
    expect(token.type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: 'Show bot token' }));
    expect(token.type).toBe('text');
    expect(screen.getByRole('button', { name: 'Hide bot token' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Remove user 111' }));
    expect(screen.queryByText('111')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove group Team' }));
    expect(screen.queryByDisplayValue('Team')).toBeNull();
  });

  it('flips the typing-indicator and notification switches', async () => {
    await renderAt('/settings?section=whatsapp');
    await screen.findByText('111');
    const failure = await screen.findByRole('switch', { name: 'Notify on task failure' });
    expect(failure.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(failure);
    expect(failure.getAttribute('aria-checked')).toBe('false');
    const typing = screen.getAllByRole('switch', { name: 'Send typing indicator' });
    expect(typing).toHaveLength(2);
    fireEvent.click(typing[0]);
    expect(typing[0].getAttribute('aria-checked')).toBe('false');
  });

  it('a heartbeat day is a pressed toggle', async () => {
    await renderAt('/settings?section=budget');
    const mon = await screen.findByRole('button', { name: 'Mon' });
    await waitFor(() => expect(mon.getAttribute('aria-pressed')).toBe('true'));
    const tue = screen.getByRole('button', { name: 'Tue' });
    fireEvent.click(tue);
    expect(tue.getAttribute('aria-pressed')).toBe('true');
  });

  it('the parallel-task limit is a named switch that hides its input when off', async () => {
    await renderAt('/settings?section=budget');
    const sw = await screen.findByRole('switch', { name: 'Limit parallel tasks' });
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByLabelText('Max parallel tasks')).toBeTruthy();
    fireEvent.click(sw);
    expect(screen.queryByLabelText('Max parallel tasks')).toBeNull();
  });

  it('subagent environments are named checkboxes', async () => {
    await renderAt('/settings?section=subagents');
    const group = await screen.findByRole('group', { name: 'Environments' });
    const chat = within(group).getByRole('checkbox', { name: 'chat' }) as HTMLInputElement;
    expect(chat.checked).toBe(false);
    fireEvent.click(chat);
    expect(chat.checked).toBe(true);
  });
});

describe('SettingsPage -- each section saves itself (calm redesign gap fixes)', () => {
  it('Telegram has its own Save, and there is no page-level Save', async () => {
    await renderAt('/settings?section=telegram');
    await screen.findByText('111');
    const telegram = document.getElementById('settings-sec-telegram')!;
    const save = within(telegram).getAllByRole('button', { name: 'Save' })[0] as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(within(telegram).getByRole('button', { name: 'Remove user 111' }));
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(api.updateTelegramConfig).toHaveBeenCalledTimes(1));
    expect(api.updateTelegramConfig.mock.calls[0][0]).toMatchObject({ enabled: true, bot_token: 'tok', allowed_user_ids: [] });
    // Every Save on the page belongs to a section.
    for (const btn of screen.getAllByRole('button', { name: 'Save' })) {
      expect(btn.closest('section[id^="settings-sec-"]')).not.toBeNull();
    }
  });

  it('an unsaved Telegram edit survives a trip to another section', async () => {
    await renderAt('/settings?section=telegram');
    await screen.findByText('111');
    fireEvent.click(screen.getByRole('button', { name: 'Remove user 111' }));
    await openSection('Appearance');
    await screen.findByRole('heading', { name: 'Appearance' });
    await openSection('Telegram');
    await screen.findByRole('heading', { name: 'Telegram' });
    expect(screen.queryByText('111')).toBeNull();
  });

  it('Insights per prompt saves through the whole self_evolution object', async () => {
    await renderAt('/settings?section=context');
    const input = await screen.findByRole('spinbutton', { name: 'Insights per prompt' }) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe('5'));
    fireEvent.change(input, { target: { value: '9' } });
    const block = input.closest('[data-setting="insightsPerPrompt"]') as HTMLElement;
    fireEvent.click(within(block).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    const body = api.updateSettings.mock.calls[0][0];
    // The server REPLACES self_evolution whole, so the sibling keys must ride along.
    expect(body).toEqual({ self_evolution: expect.objectContaining({ insight_injection_max_results: 9, max_insights: 77, enabled: true }) });
  });

  it('Evaluation saves the general form from its own section', async () => {
    await renderAt('/settings?section=evaluation');
    fireEvent.click(await screen.findByRole('button', { name: 'Remove keyword draft' }));
    const evaluation = document.getElementById('settings-sec-evaluation')!;
    fireEvent.click(within(evaluation).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    expect(api.updateSettings.mock.calls[0][0]).toMatchObject({ evaluation_skip_keywords: [] });
  });
});

describe('SettingsPage -- sections, deep links and search', () => {
  it('the agents sections and System logs are in the nav and render only in their own group', async () => {
    await renderAt('/settings');
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    for (const name of ['Subagent spawning', 'Knowledge graph', 'Self-evolution', 'System logs']) {
      expect(within(nav).getByRole('link', { name: new RegExp(`^${name}`) })).toBeTruthy();
      expect(screen.queryByRole('heading', { name })).toBeNull();
    }
    await openSection('System logs');
    expect(await screen.findByRole('heading', { name: 'System logs' })).toBeTruthy();
    expect(screen.getByText('logs')).toBeTruthy();
  });

  it('an unknown section id shows the default view', async () => {
    await renderAt('/settings?section=nope');
    expect(await screen.findByRole('heading', { name: 'Appearance' })).toBeTruthy();
  });

  it('the Voice section links to Voice diagnostics', async () => {
    await renderAt('/settings?section=voice');
    expect(screen.getByRole('link', { name: 'Voice diagnostics' }).getAttribute('href')).toBe('/voice-diagnostics');
  });

  it('search finds a setting by label or former name and jumps to its section', async () => {
    await renderAt('/settings');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: 'reflection' } });
    const hit = await screen.findByRole('button', { name: /^Self-evolution/ });
    fireEvent.click(hit);
    expect(await screen.findByRole('heading', { name: 'Self-evolution' })).toBeTruthy();
    expect(screen.getByTestId('location').textContent).toBe('/settings?section=self-evolution&setting=selfEvolution');
  });

  it('a voice setting found by search opens the Voice panel on it', async () => {
    await renderAt('/settings');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: 'barge' } });
    fireEvent.click(await screen.findByRole('button', { name: /^Interrupt while speaking/ }));
    expect(screen.getByTestId('location').textContent).toBe('/settings?section=voice&voice=bargeIn');
  });
});

describe('SettingsPage -- phone: a grouped list that pushes sections', () => {
  it('lists the sections as links and pushes one as its own page', async () => {
    setViewport(true);
    await renderAt('/settings');
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    const link = within(nav).getByRole('link', { name: /^Telegram/ });
    expect(link.getAttribute('href')).toBe('/settings?section=telegram');
    // The list shows no section content.
    expect(screen.queryByLabelText('Bot token')).toBeNull();
    fireEvent.click(link);
    // The pushed section's title is the page title, with a way back.
    expect(await screen.findByRole('heading', { name: 'Telegram', level: 1 })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe('/settings');
    // Only that section: WhatsApp is its neighbour in the desktop group.
    expect(screen.queryByRole('heading', { name: 'WhatsApp' })).toBeNull();
  });
});

describe('settings index', () => {
  it('every searchable setting is drawn by its section', async () => {
    for (const s of SETTINGS_SECTIONS.filter(x => x.id !== 'voice')) {
      render(wrap(<SettingsPage />, `/settings?section=${s.id}`));
      await screen.findByRole('heading', { name: s.label });
      const section = document.getElementById(`settings-sec-${s.id}`)!;
      const drawn = [...section.querySelectorAll('[data-setting]')].map(el => el.getAttribute('data-setting'));
      const indexed = SETTINGS_ENTRIES.filter(e => e.section === s.id).map(e => e.id);
      expect({ section: s.id, drawn: drawn.sort() }).toEqual({ section: s.id, drawn: indexed.sort() });
      cleanup();
    }
  });
});

describe('SettingsPage -- a Save commits only what its block shows (SET-02)', () => {
  it('a Budget edit is not written by a Save in Pipeline and roles', async () => {
    await renderAt('/settings?section=budget');
    const ttl = await screen.findByLabelText('Per-task lock TTL (seconds)') as HTMLInputElement;
    await waitFor(() => expect(ttl.value).toBe('300'));
    fireEvent.change(ttl, { target: { value: '301' } });

    await openSection('Pipeline and roles');
    await screen.findByRole('heading', { name: 'Pipeline and roles' });
    const intelligence = document.querySelector('[data-setting="intelligence"]') as HTMLElement;
    const save = within(intelligence).getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    // Nothing in this block changed, so its Save is not offered.
    expect(save.disabled).toBe(true);
    fireEvent.click(within(intelligence).getByRole('switch', { name: 'Skill learning' }));
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    expect(api.updateSettings.mock.calls[0][0]).toEqual({ factory_enable_skill_extraction: false });
  });

  it('the hidden Budget edit stays unsaved, and its own Save sends only it', async () => {
    await renderAt('/settings?section=budget');
    const ttl = await screen.findByLabelText('Per-task lock TTL (seconds)') as HTMLInputElement;
    await waitFor(() => expect(ttl.value).toBe('300'));
    fireEvent.change(ttl, { target: { value: '301' } });
    const advanced = document.querySelector('[data-setting="advanced"]') as HTMLElement;
    const daily = document.querySelector('[data-setting="dailyBudget"]') as HTMLElement;
    expect((within(daily).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(advanced).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    expect(api.updateSettings.mock.calls[0][0]).toEqual({ lock_ttl_seconds: 301 });
  });

  it('typing a value back to the saved one is not an edit', async () => {
    await renderAt('/settings?section=budget');
    const ttl = await screen.findByLabelText('Per-task lock TTL (seconds)') as HTMLInputElement;
    await waitFor(() => expect(ttl.value).toBe('300'));
    const advanced = document.querySelector('[data-setting="advanced"]') as HTMLElement;
    const save = within(advanced).getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    fireEvent.change(ttl, { target: { value: '301' } });
    expect(save.disabled).toBe(false);
    fireEvent.change(ttl, { target: { value: '300' } });
    expect(save.disabled).toBe(true);
  });

  it('Insights per prompt does not commit an unsaved Self-evolution edit', async () => {
    await renderAt('/settings?section=self-evolution');
    const max = await screen.findByLabelText('Max insights') as HTMLInputElement;
    await waitFor(() => expect(max.value).toBe('77'));
    fireEvent.change(max, { target: { value: '78' } });

    await openSection('Context and memory');
    const input = await screen.findByRole('spinbutton', { name: 'Insights per prompt' });
    fireEvent.change(input, { target: { value: '9' } });
    const block = input.closest('[data-setting="insightsPerPrompt"]') as HTMLElement;
    fireEvent.click(within(block).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    // The whole object (the server replaces it), at its SAVED values plus this one field.
    expect(api.updateSettings.mock.calls[0][0]).toEqual({
      self_evolution: expect.objectContaining({ insight_injection_max_results: 9, max_insights: 77 }),
    });
  });

  it('Default model saves as it is picked, with no Save button', async () => {
    await renderAt('/settings?section=models');
    const block = await waitFor(() => document.querySelector('[data-setting="defaultModel"]') as HTMLElement);
    expect(within(block).queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.click(within(block).getByRole('button', { name: 'Pick a model' }));
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    expect(api.updateSettings.mock.calls[0][0]).toEqual({ default_model: 'prov/picked-model' });
  });

  // Chat UX plan E: `chat_backend` is "Default for new chats", set HERE (and over
  // HTTP) and never by a harness pick inside a chat. Absent reads as Pi, as the
  // server reads it (MainChatPool#defaultBackend).
  it('Default harness for new chats saves chat_backend alone as it is picked', async () => {
    await renderAt('/settings?section=models');
    const select = await screen.findByRole('combobox', { name: 'Default harness for new chats' }) as HTMLSelectElement;
    expect(select.value).toBe('pi');
    expect([...select.options].map((o) => o.textContent)).toEqual(['Pi', 'Claude Code']);
    const block = select.closest('[data-setting="chatHarness"]') as HTMLElement;
    expect(within(block).queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.change(select, { target: { value: 'claude-code' } });
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    expect(api.updateSettings.mock.calls[0][0]).toEqual({ chat_backend: 'claude-code' });
  });
});

describe('SettingsPage -- unsaved edits are never dropped silently (SET-01, SET-04)', () => {
  it('marks the section holding an unsaved edit in the nav', async () => {
    await renderAt('/settings?section=budget');
    const ttl = await screen.findByLabelText('Per-task lock TTL (seconds)') as HTMLInputElement;
    await waitFor(() => expect(ttl.value).toBe('300'));
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(within(nav).getByRole('link', { name: /^Budget and operations/ }).textContent).not.toMatch(/Unsaved/);
    fireEvent.change(ttl, { target: { value: '301' } });
    expect(within(nav).getByRole('link', { name: /^Budget and operations/ }).textContent).toMatch(/Unsaved/);
    // Advanced and Evaluation share one switch, but a lock TTL is Budget's alone.
    expect(within(nav).getByRole('link', { name: /^Evaluation/ }).textContent).not.toMatch(/Unsaved/);
  });

  it('asks before leaving Settings with an unsaved edit; Keep editing stays', async () => {
    await renderAt('/settings?section=budget');
    const ttl = await screen.findByLabelText('Per-task lock TTL (seconds)') as HTMLInputElement;
    await waitFor(() => expect(ttl.value).toBe('300'));
    fireEvent.change(ttl, { target: { value: '301' } });
    fireEvent.click(screen.getByRole('link', { name: 'Go to tasks' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Discard unsaved changes?' });
    expect(dialog.textContent).toMatch(/Budget and operations/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.getByTestId('location').textContent).toBe('/settings?section=budget');
    expect((screen.getByLabelText('Per-task lock TTL (seconds)') as HTMLInputElement).value).toBe('301');
  });

  it('Discard leaves', async () => {
    await renderAt('/settings?section=budget');
    const ttl = await screen.findByLabelText('Per-task lock TTL (seconds)') as HTMLInputElement;
    await waitFor(() => expect(ttl.value).toBe('300'));
    fireEvent.change(ttl, { target: { value: '301' } });
    fireEvent.click(screen.getByRole('link', { name: 'Go to tasks' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Discard' }));
    expect(await screen.findByRole('heading', { name: 'Tasks page' })).toBeTruthy();
  });

  it('does not ask when moving between sections, nor once the edit is saved', async () => {
    await renderAt('/settings?section=budget');
    const ttl = await screen.findByLabelText('Per-task lock TTL (seconds)') as HTMLInputElement;
    await waitFor(() => expect(ttl.value).toBe('300'));
    fireEvent.change(ttl, { target: { value: '301' } });
    await openSection('Telegram');
    await screen.findByRole('heading', { name: 'Telegram' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await openSection('Budget and operations');
    const advanced = await waitFor(() => document.querySelector('[data-setting="advanced"]') as HTMLElement);
    fireEvent.click(within(advanced).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(advanced).getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true));
    fireEvent.click(screen.getByRole('link', { name: 'Go to tasks' }));
    expect(await screen.findByRole('heading', { name: 'Tasks page' })).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('a reload with an unsaved edit is held by beforeunload', async () => {
    await renderAt('/settings?section=budget');
    const ttl = await screen.findByLabelText('Per-task lock TTL (seconds)') as HTMLInputElement;
    await waitFor(() => expect(ttl.value).toBe('300'));
    const before = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(before);
    expect(before.defaultPrevented).toBe(false);
    fireEvent.change(ttl, { target: { value: '301' } });
    const after = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(true);
  });

  it('phone: a pushed section with an unsaved edit has a save bar that saves it', async () => {
    setViewport(true);
    await renderAt('/settings?section=budget');
    const ttl = await screen.findByLabelText('Per-task lock TTL (seconds)') as HTMLInputElement;
    await waitFor(() => expect(ttl.value).toBe('300'));
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
    fireEvent.change(ttl, { target: { value: '301' } });
    const bar = screen.getByRole('region', { name: 'Unsaved changes' });
    fireEvent.click(within(bar).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    expect(api.updateSettings.mock.calls[0][0]).toEqual({ lock_ttl_seconds: 301 });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull());
  });

  it('phone: the list marks a section with an unsaved edit', async () => {
    setViewport(true);
    await renderAt(['/settings', '/settings?section=budget']);
    const ttl = await screen.findByLabelText('Per-task lock TTL (seconds)') as HTMLInputElement;
    await waitFor(() => expect(ttl.value).toBe('300'));
    fireEvent.change(ttl, { target: { value: '301' } });
    await act(() => router.navigate(-1));
    const nav = await screen.findByRole('navigation', { name: 'Settings sections' });
    expect(within(nav).getByRole('link', { name: /^Budget and operations/ }).textContent).toMatch(/Unsaved/);
  });
});

describe('SettingsPage -- phone back link (SET-05)', () => {
  it('pushed from the list, "< Settings" goes BACK instead of stacking the list again', async () => {
    setViewport(true);
    await renderAt('/settings');
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    fireEvent.click(within(nav).getByRole('link', { name: /^Telegram/ }));
    await screen.findByRole('heading', { name: 'Telegram', level: 1 });
    fireEvent.click(screen.getByRole('link', { name: 'Settings' }));
    await screen.findByRole('navigation', { name: 'Settings sections' });
    expect(router.state.historyAction).toBe('POP');
    expect(screen.getByTestId('location').textContent).toBe('/settings');
  });

  it('opened by a deep link, "< Settings" opens the list', async () => {
    setViewport(true);
    await renderAt('/settings?section=telegram');
    await screen.findByRole('heading', { name: 'Telegram', level: 1 });
    fireEvent.click(screen.getByRole('link', { name: 'Settings' }));
    await screen.findByRole('navigation', { name: 'Settings sections' });
    expect(router.state.historyAction).toBe('PUSH');
  });
});

describe('SettingsPage -- number fields with a range (SET-13)', () => {
  it('types freely, names the bound while out of range, and settles on leaving', async () => {
    await renderAt('/settings?section=budget');
    const chats = await screen.findByLabelText('Parallel agent chats') as HTMLInputElement;
    await waitFor(() => expect(chats.value).toBe('4'));
    fireEvent.change(chats, { target: { value: '' } });
    expect(chats.value).toBe('');
    fireEvent.change(chats, { target: { value: '99' } });
    expect(chats.value).toBe('99');
    expect(chats.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Max 16')).toBeTruthy();
    fireEvent.blur(chats);
    expect(chats.value).toBe('16');
    expect(screen.queryByText('Max 16')).toBeNull();
    const advanced = document.querySelector('[data-setting="advanced"]') as HTMLElement;
    fireEvent.click(within(advanced).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    expect(api.updateSettings.mock.calls[0][0]).toEqual({ max_parallel_chats: 16 });
  });

  it('an emptied field goes back to its value on leaving', async () => {
    await renderAt('/settings?section=budget');
    const ttl = await screen.findByLabelText('Per-task lock TTL (seconds)') as HTMLInputElement;
    await waitFor(() => expect(ttl.value).toBe('300'));
    fireEvent.change(ttl, { target: { value: '' } });
    fireEvent.blur(ttl);
    expect(ttl.value).toBe('300');
  });
});

describe('SettingsPage -- search finds a fold by its title (SET-14)', () => {
  it('"sound cleanup" finds the settings inside the Microphone fold', async () => {
    await renderAt('/settings');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: 'sound cleanup' } });
    expect(await screen.findByRole('button', { name: /^Speech detection sensitivity/ })).toBeTruthy();
  });
});
