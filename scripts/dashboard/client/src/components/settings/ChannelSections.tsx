/**
 * Settings > Channels: Telegram and WhatsApp.
 *
 * TELEGRAM HAS ITS OWN SAVE (2026-10-27). It used to be saved ONLY by a Save in
 * the page header, which sat above every tab and saved nothing else, so a user
 * who changed the budget pressed it expecting the budget to save. The header
 * Save is gone; this section's Save does exactly what that one did (PUT
 * /api/channels/telegram with the whole form, then the restart note).
 */
import { useState } from 'react';
import { Bell, Check, Eye, EyeOff, Plus, Trash2, Wifi, WifiOff } from 'lucide-react';
import WhatsAppPairingPanel from '../WhatsAppPairingPanel';
import { ToggleButton } from '../ui/ToggleButton';
import { FeatureToggle } from '../ui/FeatureToggle';
import { SaveButton } from '../ui/SaveButton';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Field, Input } from '../ui/Field';
import { CheckRow, NumberField, PILL_TOGGLE, RemovableChip } from './controls';
import { SettingsBlock, SettingsSection } from './SettingsBlock';
import { pillClass } from './pill';
import type {
  FormHandle, TelegramFormHandle, TestResult, WhatsAppFormHandle, WhatsAppToolsForm,
} from './useSettingsPageForms';

// A list row (Telegram/WhatsApp group) that wraps on a phone rather than
// squeezing its name input, id, @mention pill and remove button into 320px.
const GROUP_ROW = 'flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 rounded-md bg-surface border border-line';

function TestLine({ result, failTone }: { result: TestResult; failTone: 'text-err' | 'text-warn' }) {
  if (!result) return null;
  return (
    <div className={`flex items-center gap-1.5 text-xs mt-1 ${result.ok ? 'text-ok' : failTone}`}>
      {result.ok ? <Wifi aria-hidden="true" className="w-3 h-3" /> : <WifiOff aria-hidden="true" className="w-3 h-3" />}
      {result.message}
    </div>
  );
}

/** The @mention / all msgs switch on a group row: a word, not a colour. */
function MentionToggle({ requireMention, onToggle }: { requireMention: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className={`${PILL_TOGGLE} border-line flex items-center justify-center gap-1 px-2 py-0.5 rounded-md text-fg-2 hover:bg-surface-2`}
      title={requireMention ? 'Mention required - click to allow all messages' : 'Responds to all - click to require mention'}
    >
      {requireMention ? '@mention' : 'all msgs'}
    </button>
  );
}

export function TelegramSection({ telegram }: { telegram: TelegramFormHandle }) {
  const { form } = telegram;
  const [showToken, setShowToken] = useState(false);
  const [newUserId, setNewUserId] = useState('');
  const [newGroupId, setNewGroupId] = useState('');
  const [newGroupName, setNewGroupName] = useState('');
  const addUser = () => { if (telegram.addUserId(newUserId)) setNewUserId(''); };
  const addGroup = () => {
    if (telegram.addGroup(newGroupId, newGroupName)) { setNewGroupId(''); setNewGroupName(''); }
  };

  return (
    <SettingsSection
      id="telegram"
      title="Telegram"
      description="Restart the dashboard server after saving to apply Telegram changes."
      actions={<>
        <ToggleButton
          label="Telegram"
          enabled={form.enabled}
          onChange={() => telegram.update({ enabled: !form.enabled })}
          labels={{ on: 'Enabled', off: 'Disabled' }}
        />
        <SaveButton dirty={telegram.dirty} isPending={telegram.isSaving} onClick={telegram.save} />
      </>}
    >
      <SettingsBlock title="Bot" setting="telegramBot">
        <div className="space-y-1.5">
          {/* Associated with htmlFor, not merely adjacent: an unassociated label
              leaves this field with no accessible name, which cost more than
              accessibility. Revealed, the input is type="text" with no name, no id
              and a specimen token for a placeholder, so the page-context block's
              name-based secret check had nothing to match and would have carried the
              real token into a chat message. */}
          <label htmlFor="telegram-bot-token" className="block text-body font-medium text-fg-2">Bot token</label>
          <div className="flex gap-2">
            <div className="relative flex-1 min-w-0">
              <Input
                id="telegram-bot-token"
                type={showToken ? 'text' : 'password'}
                value={form.bot_token}
                onChange={e => telegram.update({ bot_token: e.target.value })}
                placeholder="123456789:ABCdefGHIjklMNOpqrsTUVwxyz"
                className="font-mono pr-9 coarse:pr-12"
              />
              {/* Positioned by a wrapper: IconButton's own classes include
                  `relative`, which a caller `absolute` cannot reliably beat. */}
              <span className="absolute right-0.5 top-1/2 -translate-y-1/2 coarse:right-0 flex">
                <IconButton
                  icon={showToken ? EyeOff : Eye}
                  label={showToken ? 'Hide bot token' : 'Show bot token'}
                  size="sm"
                  onClick={() => setShowToken(!showToken)}
                />
              </span>
            </div>
            <Button icon={Wifi} loading={telegram.isTesting} onClick={telegram.testConnection} disabled={!form.bot_token}>
              Test
            </Button>
          </div>
          <TestLine result={telegram.testResult} failTone="text-err" />
          <p className="text-xs text-fg-muted">
            Get a token from <span className="font-mono">@BotFather</span> on Telegram. Use /newbot to create a new bot.
          </p>
        </div>
        <FeatureToggle
          label="Send typing indicator"
          description={'Show "typing..." while the agent is processing'}
          enabled={form.send_typing_action}
          onToggle={() => telegram.update({ send_typing_action: !form.send_typing_action })}
        />
      </SettingsBlock>

      <SettingsBlock
        title="Allowed user IDs (DMs)"
        setting="telegramUsers"
        description="Only these Telegram user IDs can DM the bot. Use the /id command in Telegram to find yours."
      >
        <div className="flex gap-2">
          <div className="flex-1 min-w-0">
            <Input
              id="settings-tg-user"
              type="text"
              aria-label="Allowed user ID to add"
              value={newUserId}
              onChange={e => setNewUserId(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addUser(); } }}
              placeholder="User ID (e.g. 123456789)"
              className="font-mono"
            />
          </div>
          <Button icon={Plus} onClick={addUser}>Add</Button>
        </div>
        {form.allowed_user_ids.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {form.allowed_user_ids.map(id => (
              <RemovableChip key={id} removeLabel={`Remove user ${id}`} onRemove={() => telegram.removeUserId(id)}>
                {id}
              </RemovableChip>
            ))}
          </div>
        ) : (
          <div className="text-xs text-warn">No users allowed - the bot will reject all DMs</div>
        )}
      </SettingsBlock>

      <SettingsBlock
        title="Group chats"
        setting="telegramGroups"
        description="Group chat IDs the bot may answer in. Use /id in a group to find its ID (a negative number)."
      >
        <div className="flex flex-wrap gap-2">
          <div className="flex-1 min-w-48">
            <Input
              id="settings-tg-group"
              type="text"
              aria-label="Group ID to add"
              value={newGroupId}
              onChange={e => setNewGroupId(e.target.value)}
              placeholder="Group ID (e.g. -1001234567890)"
              className="font-mono"
            />
          </div>
          <div className="w-36">
            <Input
              type="text"
              aria-label="New group name (optional)"
              value={newGroupName}
              onChange={e => setNewGroupName(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addGroup(); } }}
              placeholder="Name (optional)"
            />
          </div>
          <Button icon={Plus} onClick={addGroup}>Add</Button>
        </div>
        {form.groups.allowlist.length > 0 ? (
          <div className="space-y-1">
            {form.groups.allowlist.map(groupId => {
              const settings = form.groups.settings[String(groupId)] || { enabled: true, requireMention: true, name: `Group ${groupId}` };
              return (
                <div key={groupId} className={GROUP_ROW}>
                  <div className="flex-1 min-w-0 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <div className="w-32">
                      <Input
                        type="text"
                        aria-label={`Name of group ${groupId}`}
                        value={settings.name}
                        onChange={e => telegram.updateGroupSetting(String(groupId), 'name', e.target.value)}
                        className="font-medium"
                      />
                    </div>
                    <span className="text-mini font-mono text-fg-muted">{groupId}</span>
                  </div>
                  <div className="flex items-center gap-3 text-xs">
                    <MentionToggle
                      requireMention={settings.requireMention}
                      onToggle={() => telegram.updateGroupSetting(String(groupId), 'requireMention', !settings.requireMention)}
                    />
                    <IconButton icon={Trash2} label={`Remove group ${settings.name}`} size="sm" onClick={() => telegram.removeGroup(groupId)} />
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="text-xs text-fg-muted">No groups configured - the bot will only respond to DMs</div>
        )}
      </SettingsBlock>
    </SettingsSection>
  );
}

export function WhatsAppSection({ whatsapp, whatsappTools }: {
  whatsapp: WhatsAppFormHandle;
  whatsappTools: FormHandle<WhatsAppToolsForm>;
}) {
  const { form } = whatsapp;
  const tools = whatsappTools.form;
  const [newPhone, setNewPhone] = useState('');
  const [newGroupId, setNewGroupId] = useState('');
  const [newGroupName, setNewGroupName] = useState('');
  const addPhone = () => { if (whatsapp.addUserId(newPhone)) setNewPhone(''); };
  const addGroup = () => {
    if (whatsapp.addGroup(newGroupId, newGroupName)) { setNewGroupId(''); setNewGroupName(''); }
  };

  return (
    <SettingsSection
      id="whatsapp"
      title="WhatsApp"
      description="The channel below decides whether the bot answers messages; restart the dashboard server after saving it. Agent access is separate and has its own Save."
      actions={<>
        <ToggleButton
          label="WhatsApp"
          enabled={form.enabled}
          onChange={() => whatsapp.update({ enabled: !form.enabled })}
          labels={{ on: 'Enabled', off: 'Disabled' }}
        />
        <SaveButton dirty={whatsapp.dirty} isPending={whatsapp.isSaving} onClick={whatsapp.save} />
      </>}
    >
      {/* Agent access. Distinct from the channel toggle above: that one decides
          whether the bot REPLIES to messages, these decide what the agent may
          read and whether it may message people. */}
      <SettingsBlock
        title="Agent access"
        setting="whatsappAccess"
        actions={<SaveButton dirty={whatsappTools.dirty} isPending={whatsappTools.mutation.isPending} onClick={whatsappTools.save} />}
      >
        <CheckRow
          checked={!!tools.read_enabled}
          onChange={e => whatsappTools.update({ read_enabled: e.target.checked })}
          className="text-body"
        >
          Let the agent read my WhatsApp
          <span className="block text-note text-fg-muted">
            Contacts, chats and message history become searchable by the agent. Anything it
            reads is sent to your model provider.
          </span>
        </CheckRow>
        <CheckRow
          checked={!!tools.send_enabled}
          onChange={e => whatsappTools.update({ send_enabled: e.target.checked })}
          className="text-body"
        >
          Let the agent send WhatsApp messages
          <span className="block text-note text-fg-muted">
            Messages go out from your own number to anyone in your contacts. The first message
            to each person is held until you confirm it. Turning this off stops sending
            immediately, without a restart.
          </span>
        </CheckRow>
        <NumberField
          label="Send rate limit (per minute)"
          help="1-60. Keeps a mistake from looking like bulk messaging, which is what gets numbers banned."
          min={1}
          max={60}
          value={tools.send_rate_per_minute ?? 10}
          onChange={v => whatsappTools.update({ send_rate_per_minute: v })}
          disabled={!tools.send_enabled}
        />
      </SettingsBlock>

      <SettingsBlock title="Channel" setting="whatsappSession">
        <Field label="Session path" help="Directory where the WhatsApp session credentials are stored. Use Link device below to pair.">
          <div className="flex gap-2">
            <div className="flex-1 min-w-0">
              <Input
                type="text"
                value={form.session_path}
                onChange={e => whatsapp.update({ session_path: e.target.value })}
                placeholder="CONFIG/whatsapp-session"
                className="font-mono"
              />
            </div>
            <Button icon={Wifi} loading={whatsapp.isTesting} onClick={whatsapp.testConnection}>
              Test
            </Button>
          </div>
          <TestLine result={whatsapp.testResult} failTone="text-warn" />
        </Field>

        <WhatsAppPairingPanel />

        <FeatureToggle
          label="Send typing indicator"
          description={'Show "typing..." while the agent is processing'}
          enabled={form.send_typing_action}
          onToggle={() => whatsapp.update({ send_typing_action: !form.send_typing_action })}
        />
      </SettingsBlock>

      <SettingsBlock
        title="Allowed phone numbers (DMs)"
        setting="whatsappNumbers"
        description="Only these numbers can DM the bot. International format without +, e.g. 15551234567."
      >
        <div className="flex gap-2">
          <div className="flex-1 min-w-0">
            <Input
              id="settings-wa-phone"
              type="text"
              aria-label="Allowed phone number to add"
              value={newPhone}
              onChange={e => setNewPhone(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addPhone(); } }}
              placeholder="e.g. 15551234567"
              className="font-mono"
            />
          </div>
          <Button icon={Plus} onClick={addPhone}>Add</Button>
        </div>
        {form.allowed_user_ids.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {form.allowed_user_ids.map(phone => (
              <RemovableChip key={phone} removeLabel={`Remove number ${phone}`} onRemove={() => whatsapp.removeUserId(phone)}>
                {phone}
              </RemovableChip>
            ))}
          </div>
        ) : (
          <div className="text-xs text-warn">No numbers allowed - the bot will reject all DMs</div>
        )}
      </SettingsBlock>

      <SettingsBlock
        title="Group chats"
        setting="whatsappGroups"
        description="Group JIDs (e.g. 1234567890@g.us) the bot may answer in."
      >
        <div className="flex flex-wrap gap-2">
          <div className="flex-1 min-w-48">
            <Input
              id="settings-wa-group"
              type="text"
              aria-label="Group JID to add"
              value={newGroupId}
              onChange={e => setNewGroupId(e.target.value)}
              placeholder="Group JID (e.g. 1234567890@g.us)"
              className="font-mono"
            />
          </div>
          <div className="w-36">
            <Input
              type="text"
              aria-label="New WhatsApp group name (optional)"
              value={newGroupName}
              onChange={e => setNewGroupName(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addGroup(); } }}
              placeholder="Name (optional)"
            />
          </div>
          <Button icon={Plus} onClick={addGroup}>Add</Button>
        </div>
        {form.groups.allowlist.length > 0 ? (
          <div className="space-y-1">
            {form.groups.allowlist.map(jid => {
              const settings = form.groups.settings[jid] || { enabled: true, requireMention: true, name: jid };
              return (
                <div key={jid} className={GROUP_ROW}>
                  <div className="flex-1 min-w-0 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <div className="w-32">
                      <Input
                        type="text"
                        aria-label={`Name of group ${jid}`}
                        value={settings.name}
                        onChange={e => whatsapp.updateGroupSetting(jid, 'name', e.target.value)}
                        className="font-medium"
                      />
                    </div>
                    <span className="text-mini font-mono text-fg-muted break-all">{jid}</span>
                  </div>
                  <div className="flex items-center gap-3 text-xs">
                    <MentionToggle
                      requireMention={settings.requireMention}
                      onToggle={() => whatsapp.updateGroupSetting(jid, 'requireMention', !settings.requireMention)}
                    />
                    <IconButton icon={Trash2} label={`Remove group ${settings.name}`} size="sm" onClick={() => whatsapp.removeGroup(jid)} />
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="text-xs text-fg-muted">No groups configured - the bot will only respond to DMs</div>
        )}
      </SettingsBlock>

      <SettingsBlock title="Notifications" setting="whatsappNotifications">
        <FeatureToggle
          icon={Bell}
          label="Outbound notifications"
          enabled={!!form.notifications?.enabled}
          onToggle={() => whatsapp.updateNotifications({ enabled: !form.notifications?.enabled })}
        />
        {form.notifications?.enabled && (
          <div className="space-y-3 pl-2">
            <Field label="Default chat ID" help="Phone number or group JID where task notifications are sent.">
              <Input
                type="text"
                value={form.notifications?.default_chat_id ?? ''}
                onChange={e => whatsapp.updateNotifications({ default_chat_id: e.target.value || null })}
                placeholder="e.g. 15551234567 or 1234567890@g.us"
                className="font-mono"
              />
            </Field>
            <FeatureToggle
              label="Notify on task complete"
              enabled={!!form.notifications?.notify_on_task_complete}
              onToggle={() => whatsapp.updateNotifications({ notify_on_task_complete: !form.notifications?.notify_on_task_complete })}
            />
            <FeatureToggle
              label="Notify on task failure"
              enabled={!!form.notifications?.notify_on_task_failure}
              onToggle={() => whatsapp.updateNotifications({ notify_on_task_failure: !form.notifications?.notify_on_task_failure })}
            />
            <div className="space-y-1.5">
              <div id="settings-wa-priorities" className="text-cap font-medium text-fg-2">Priority filter</div>
              <div role="group" aria-labelledby="settings-wa-priorities" className="flex gap-2">
                {(['High', 'Medium', 'Low'] as const).map(p => {
                  const active = form.notifications?.notify_priorities?.includes(p) ?? false;
                  return (
                    <button
                      key={p}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        const current = form.notifications?.notify_priorities ?? [];
                        whatsapp.updateNotifications({ notify_priorities: active ? current.filter(x => x !== p) : [...current, p] });
                      }}
                      className={pillClass(active)}
                    >
                      {active && <Check aria-hidden="true" className="w-3 h-3" />}
                      {p}
                    </button>
                  );
                })}
              </div>
              <p className="text-xs text-fg-muted">Only notify for tasks at these priority levels.</p>
            </div>
          </div>
        )}
      </SettingsBlock>
    </SettingsSection>
  );
}
