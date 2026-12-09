import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import qrcode from 'qrcode';
import { atomicWrite, readAdvancedSettings } from '../../../../core/file-ops.js';
import { withErrorHandler } from '../../lib/route-helpers.js';
import { makeUploadMiddleware } from '../../lib/upload-middleware.js';
import { buildOutboundContent } from '../../lib/whatsapp-media.js';
import { describePairing, jidDigits, phoneFromJid } from '../../lib/whatsapp-pairing.js';
import { createSendGuard } from '../../lib/whatsapp-send-guard.js';
import { createWorkspaceContext } from '../../lib/workspace-context.js';

/** The ceiling for one file sent through the WhatsApp send door. */
const WHATSAPP_SEND_MAX_BYTES = 100 * 1024 * 1024;

/** Baileys content keys that carry a file -- every kind `buildOutboundContent` can produce. */
const MEDIA_KINDS = ['image', 'video', 'audio', 'document'];

/**
 * The linked account's own bare JIDs, phone and LID, with the device suffix
 * stripped (`15550000000:1@s.whatsapp.net` -> `15550000000@s.whatsapp.net`).
 *
 * @param {{id?: string, lid?: string}|null|undefined} user - `sock.user`
 * @returns {string[]}
 */
function ownJidsOf(user) {
  return [user?.id, user?.lid]
    .filter(Boolean)
    .map((j) => `${jidDigits(j)}@${String(j).split('@')[1]}`);
}

/**
 * REST API for managing channel configuration (Telegram, etc.).
 * Config lives in CONFIG/channels-config.json.
 *
 * @param {string} projectRoot
 * @param {string} configDir
 * @param {{ getWhatsApp?: () => ({ startPairing: function, cancelPairing: function, getPairing: function, sock?: any, store?: any }|null), maxUploadBytes?: number }} [deps]
 *   `getWhatsApp` is a LAZY accessor because the channel is created after the
 *   routes are mounted in `server/index.js`; it is only ever called on a request.
 *   `maxUploadBytes` overrides the 100 MB file cap on the send door (test seam).
 * @returns {import('express').Router}
 */
export default function channelsRouter(projectRoot, configDir, { getWhatsApp, maxUploadBytes = WHATSAPP_SEND_MAX_BYTES } = {}) {
  const router = Router();
  const configPath = path.join(configDir, 'channels-config.json');

  /**
   * Read and parse the channels config file.
   * @returns {object}
   */
  function readConfig() {
    try {
      return JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch {
      return {};
    }
  }

  /**
   * Write the channels config file (atomic).
   * @param {object} config
   */
  function writeConfig(config) {
    atomicWrite(configPath, JSON.stringify(config, null, 2) + '\n');
  }

  // GET /api/channels - list all channel configs
  router.get('/', withErrorHandler('list channels', (req, res) => {
    const config = readConfig();
    res.json(config);
  }));

  // GET /api/channels/telegram - get Telegram config
  router.get('/telegram', withErrorHandler('get telegram config', (req, res) => {
    const config = readConfig();
    const tg = config.telegram || {
      enabled: false,
      bot_token: '',
      allowed_user_ids: [],
      send_typing_action: true,
      groups: { allowlist: [], settings: {} },
    };
    res.json(tg);
  }));

  // PUT /api/channels/telegram - update Telegram config
  router.put('/telegram', withErrorHandler('update telegram config', (req, res) => {
    const body = req.body;
    if (!body || typeof body !== 'object') {
      return res.status(400).json({ error: 'Request body must be a JSON object' });
    }

    // Validate fields
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
      return res.status(400).json({ error: 'enabled must be a boolean' });
    }
    if (body.bot_token !== undefined && typeof body.bot_token !== 'string') {
      return res.status(400).json({ error: 'bot_token must be a string' });
    }
    if (body.allowed_user_ids !== undefined) {
      if (!Array.isArray(body.allowed_user_ids)) {
        return res.status(400).json({ error: 'allowed_user_ids must be an array' });
      }
      for (const id of body.allowed_user_ids) {
        if (typeof id !== 'number' || !Number.isInteger(id)) {
          return res.status(400).json({ error: 'allowed_user_ids must contain only integers' });
        }
      }
    }
    if (body.groups !== undefined) {
      if (typeof body.groups !== 'object' || Array.isArray(body.groups) || body.groups === null) {
        return res.status(400).json({ error: 'groups must be an object' });
      }
      if (body.groups.allowlist !== undefined) {
        if (!Array.isArray(body.groups.allowlist)) {
          return res.status(400).json({ error: 'groups.allowlist must be an array' });
        }
        for (const id of body.groups.allowlist) {
          if (typeof id !== 'number' || !Number.isInteger(id)) {
            return res.status(400).json({ error: 'groups.allowlist must contain only integers' });
          }
        }
      }
      if (body.groups.settings !== undefined) {
        if (typeof body.groups.settings !== 'object' || Array.isArray(body.groups.settings) || body.groups.settings === null) {
          return res.status(400).json({ error: 'groups.settings must be an object' });
        }
        for (const [key, val] of Object.entries(body.groups.settings)) {
          if (typeof val !== 'object' || val === null || Array.isArray(val)) {
            return res.status(400).json({ error: `groups.settings.${key} must be an object` });
          }
        }
      }
    }

    // Merge with existing config
    const config = readConfig();
    const existing = config.telegram || {};
    config.telegram = { ...existing, ...body };

    writeConfig(config);
    res.json({ ok: true, config: config.telegram });
  }));

  // POST /api/channels/telegram/test - test bot connection
  router.post('/telegram/test', withErrorHandler('test telegram connection', async (req, res) => {
    const config = readConfig();
    const token = (req.body && req.body.bot_token) || (config.telegram && config.telegram.bot_token);

    if (!token) {
      return res.status(400).json({ ok: false, error: 'No bot token provided' });
    }

    try {
      // Use the Telegram Bot API directly to avoid creating a full Bot instance
      const response = await fetch(`https://api.telegram.org/bot${token}/getMe`);
      const data = await response.json();

      if (data.ok) {
        res.json({
          ok: true,
          bot: {
            id: data.result.id,
            username: data.result.username,
            first_name: data.result.first_name,
            is_bot: data.result.is_bot,
          },
        });
      } else {
        res.json({ ok: false, error: data.description || 'Unknown error from Telegram API' });
      }
    } catch (err) {
      res.json({ ok: false, error: 'Failed to connect: ' + err.message });
    }
  }));

  // GET /api/channels/whatsapp - get WhatsApp config
  router.get('/whatsapp', withErrorHandler('get whatsapp config', (req, res) => {
    const config = readConfig();
    const wa = config.whatsapp || {
      enabled: false,
      session_path: 'CONFIG/whatsapp-session',
      allowed_user_ids: [],
      send_typing_action: true,
      groups: { allowlist: [], settings: {} },
      notifications: {
        enabled: false,
        default_chat_id: null,
        notify_on_task_complete: false,
        notify_on_task_failure: false,
        notify_priorities: ['High'],
        rate_limit_per_minute: 30,
      },
    };
    res.json(wa);
  }));

  // PUT /api/channels/whatsapp - update WhatsApp config
  router.put('/whatsapp', withErrorHandler('update whatsapp config', (req, res) => {
    const body = req.body;
    if (!body || typeof body !== 'object') {
      return res.status(400).json({ error: 'Request body must be a JSON object' });
    }

    // Validate fields
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
      return res.status(400).json({ error: 'enabled must be a boolean' });
    }
    if (body.self_chat !== undefined && typeof body.self_chat !== 'boolean') {
      return res.status(400).json({ error: 'self_chat must be a boolean' });
    }
    if (body.session_path !== undefined && typeof body.session_path !== 'string') {
      return res.status(400).json({ error: 'session_path must be a string' });
    }
    if (body.allowed_user_ids !== undefined) {
      if (!Array.isArray(body.allowed_user_ids)) {
        return res.status(400).json({ error: 'allowed_user_ids must be an array' });
      }
      for (const id of body.allowed_user_ids) {
        if (typeof id !== 'string') {
          return res.status(400).json({ error: 'allowed_user_ids must contain strings (phone numbers)' });
        }
      }
    }
    if (body.groups !== undefined) {
      if (typeof body.groups !== 'object' || Array.isArray(body.groups) || body.groups === null) {
        return res.status(400).json({ error: 'groups must be an object' });
      }
      if (body.groups.allowlist !== undefined) {
        if (!Array.isArray(body.groups.allowlist)) {
          return res.status(400).json({ error: 'groups.allowlist must be an array' });
        }
      }
      if (body.groups.settings !== undefined) {
        if (typeof body.groups.settings !== 'object' || Array.isArray(body.groups.settings) || body.groups.settings === null) {
          return res.status(400).json({ error: 'groups.settings must be an object' });
        }
      }
    }

    if (body.notifications !== undefined) {
      if (typeof body.notifications !== 'object' || Array.isArray(body.notifications) || body.notifications === null) {
        return res.status(400).json({ error: 'notifications must be an object' });
      }
      const n = body.notifications;
      if (n.enabled !== undefined && typeof n.enabled !== 'boolean') {
        return res.status(400).json({ error: 'notifications.enabled must be a boolean' });
      }
      if (n.notify_on_task_complete !== undefined && typeof n.notify_on_task_complete !== 'boolean') {
        return res.status(400).json({ error: 'notifications.notify_on_task_complete must be a boolean' });
      }
      if (n.notify_on_task_failure !== undefined && typeof n.notify_on_task_failure !== 'boolean') {
        return res.status(400).json({ error: 'notifications.notify_on_task_failure must be a boolean' });
      }
      if (n.notify_priorities !== undefined && !Array.isArray(n.notify_priorities)) {
        return res.status(400).json({ error: 'notifications.notify_priorities must be an array' });
      }
      if (n.rate_limit_per_minute !== undefined && (typeof n.rate_limit_per_minute !== 'number' || !Number.isInteger(n.rate_limit_per_minute))) {
        return res.status(400).json({ error: 'notifications.rate_limit_per_minute must be an integer' });
      }
    }

    // Merge with existing config
    const config = readConfig();
    const existing = config.whatsapp || {};
    config.whatsapp = { ...existing, ...body };
    if (body.groups) {
      config.whatsapp.groups = { ...(existing.groups || {}), ...body.groups };
    }
    if (body.notifications) {
      config.whatsapp.notifications = { ...(existing.notifications || {}), ...body.notifications };
    }

    writeConfig(config);
    res.json({ ok: true, config: config.whatsapp });
  }));

  // POST /api/channels/whatsapp/test - check WhatsApp session status
  router.post('/whatsapp/test', withErrorHandler('test whatsapp connection', (req, res) => {
    const config = readConfig();
    const waConfig = config.whatsapp || {};
    const sessionPath = path.resolve(projectRoot, waConfig.session_path || 'CONFIG/whatsapp-session');

    // Check if session creds file exists (Baileys stores creds.json)
    const credsPath = path.join(sessionPath, 'creds.json');
    const hasSession = fs.existsSync(credsPath);

    if (!hasSession) {
      res.json({
        ok: true,
        connection: {
          connected: false,
          phone_number: '',
          name: '',
          message: 'No session found. Start the server with WhatsApp enabled and scan the QR code in the terminal.',
        },
      });
      return;
    }

    // Parse creds to get phone number if available
    try {
      const creds = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
      const me = creds.me;
      const phone = phoneFromJid(me?.id);
      const name = me?.name || '';
      res.json({
        ok: true,
        connection: {
          connected: !!phone,
          phone_number: phone || '',
          name,
          message: phone ? `Session found for ${phone}` : 'Session file exists but not authenticated',
        },
      });
    } catch {
      res.json({
        ok: true,
        connection: {
          connected: false,
          phone_number: '',
          name: '',
          message: 'Session file unreadable.',
        },
      });
    }
  }));

  /**
   * Shape the live pairing state for the client, rendering the QR string to a
   * data URL here so the browser needs no QR library of its own.
   * @param {object} state
   */
  async function pairingResponse(state) {
    return {
      ok: true,
      state,
      view: describePairing(state),
      qrDataUrl: state.qr ? await qrcode.toDataURL(state.qr, { margin: 1, width: 320 }) : null,
    };
  }

  /**
   * The channel handle, or a 503. Absent means the server was started before this
   * wiring existed -- say so rather than reporting an empty pairing state, which
   * would look exactly like "your account cannot link".
   */
  function requireWhatsApp(res) {
    const wa = getWhatsApp ? getWhatsApp() : null;
    if (!wa) {
      res.status(503).json({ ok: false, error: 'WhatsApp channel is not initialised on this server' });
      return null;
    }
    return wa;
  }

  // GET /api/channels/whatsapp/pairing - current link state (polled while the panel is open)
  router.get('/whatsapp/pairing', withErrorHandler('get whatsapp pairing', async (req, res) => {
    const wa = requireWhatsApp(res);
    if (!wa) return;
    res.json(await pairingResponse(wa.getPairing()));
  }));

  // POST /api/channels/whatsapp/pairing - open a connection and start issuing QR codes
  router.post('/whatsapp/pairing', withErrorHandler('start whatsapp pairing', async (req, res) => {
    const wa = requireWhatsApp(res);
    if (!wa) return;
    res.json(await pairingResponse(await wa.startPairing()));
  }));

  // DELETE /api/channels/whatsapp/pairing - close the socket, keep stored credentials
  router.delete('/whatsapp/pairing', withErrorHandler('cancel whatsapp pairing', async (req, res) => {
    const wa = requireWhatsApp(res);
    if (!wa) return;
    res.json(await pairingResponse(wa.cancelPairing()));
  }));

  /**
   * The send guard, built once per router and holding the rate-limit window and
   * the set of already-confirmed recipients. Rebuilt per request it would forget
   * both, which turns the rate limit into decoration and re-prompts forever.
   * Settings are read PER CHECK inside the guard, so the kill switch still takes
   * effect without a restart.
   */
  let sendGuard = null;
  const guardFor = (wa) => {
    if (!sendGuard) {
      const ctx = createWorkspaceContext(projectRoot);
      sendGuard = createSendGuard({
        store: wa.store,
        auditPath: ctx.whatsappAuditPath,
        readSettings: () => readAdvancedSettings(projectRoot).whatsapp_tools || {},
        // Read live: the socket, and so its user, is replaced on every relink.
        getOwnJids: () => ownJidsOf(getWhatsApp?.()?.sock?.user),
      });
    }
    return sendGuard;
  };

  /**
   * Audit a guard refusal and answer it: 409 when the owner can resolve it
   * (confirm, or pick a candidate), 403 otherwise. Shared by every guarded route.
   */
  function refuse(res, guard, verdict, meta) {
    guard.record(verdict, meta);
    const status = verdict.reason === 'confirmation_required' || verdict.reason === 'ambiguous_recipient' ? 409 : 403;
    return res.status(status).json({
      ok: false,
      reason: verdict.reason,
      jid: verdict.jid,
      name: verdict.name,
      candidates: verdict.candidates,
      limit: verdict.limit,
    });
  }

  /**
   * POST /api/channels/whatsapp/send - THE ONLY DOOR TO THE SOCKET.
   *
   * Every guard is enforced here rather than in the agent tool: the tool is one
   * caller, and the tool factory also runs in the supervisor process where no
   * socket exists. See `lib/whatsapp-send-guard.js` for why each guard exists.
   *
   * Two body shapes, one set of guards. JSON `{recipient, text, confirm,
   * allow_unknown}` sends text. multipart/form-data sends ONE file (field
   * `files`) with string fields `recipient`, optional `text` / `caption`, and
   * `confirm` / `allow_unknown` -- true only for the exact string 'true', since
   * a form cannot carry a boolean. `allow_unknown` lets a phone number with no
   * contact row past the known-contact rule for THIS request only. The upload
   * parser runs only on multipart requests, so the JSON path is unchanged.
   */
  const fileUpload = makeUploadMiddleware({ maxBytes: maxUploadBytes, maxFiles: 1 });
  const parseIfMultipart = (req, res, next) => (req.is('multipart/form-data') ? fileUpload(req, res, next) : next());

  router.post('/whatsapp/send', parseIfMultipart, withErrorHandler('send whatsapp message', async (req, res) => {
    const wa = requireWhatsApp(res);
    if (!wa) return;

    const multipart = !!req.is('multipart/form-data');
    const { recipient, text, caption } = req.body || {};
    const confirm = multipart ? req.body?.confirm === 'true' : req.body?.confirm === true;
    const allowUnknown = multipart ? req.body?.allow_unknown === 'true' : req.body?.allow_unknown === true;
    const file = multipart ? (req.files || [])[0] : undefined;
    if (!recipient || typeof recipient !== 'string') {
      return res.status(400).json({ ok: false, error: 'recipient is required' });
    }
    if (!file && (!text || typeof text !== 'string' || !text.trim())) {
      // An empty body is a caller bug, not a blank message the owner wanted.
      return res.status(400).json({ ok: false, error: 'text is required' });
    }

    // Shaped BEFORE the guard so a refusal is audited with the file's kind;
    // nothing reaches the socket until the guard says so. ONE caption: `caption`
    // wins, else `text` becomes it (the builder's rule). Sending text as a second
    // message would be two sends for one request -- the rate limit charged twice
    // and one decision split across two audit lines.
    let content = { text };
    let meta = { text };
    if (file) {
      try {
        content = buildOutboundContent({ buffer: file.buffer, fileName: file.originalname, caption, text });
      } catch (err) {
        return res.status(400).json({ ok: false, error: err.message });
      }
      meta = {
        text: content.caption,
        kind: MEDIA_KINDS.find((k) => content[k]),
        fileName: file.originalname,
        bytes: file.size,
      };
    }

    const guard = guardFor(wa);
    const verdict = guard.check({ recipient, confirm, allowUnknown });
    if (!verdict.ok) return refuse(res, guard, verdict, meta);

    if (!wa.sock?.user) {
      return res.status(503).json({ ok: false, error: 'WhatsApp is not connected -- link a device first' });
    }

    let sent;
    try {
      sent = await wa.sock.sendMessage(verdict.jid, content);
    } catch (err) {
      // Recorded as a FAILURE: reporting success on a throw is how "I sent it"
      // becomes a false statement to the owner.
      guard.record({ ...verdict, ok: false, reason: 'send_failed' }, { ...meta, error: err.message });
      return res.status(502).json({ ok: false, reason: 'send_failed', error: err.message });
    }

    guard.record(verdict, meta);
    // The id is what delete / edit / react address later.
    res.json({ ok: true, jid: verdict.jid, name: verdict.name, id: sent?.key?.id ?? null });
  }));

  /**
   * POST /api/channels/whatsapp/{delete,edit,react,delete-for-me} -- act on a
   * message WE already sent. Body `{recipient, id, confirm, allow_unknown}` plus
   * `text` (edit), `emoji` (react; '' removes) or `timestamp` (delete-for-me,
   * epoch SECONDS of the message; the caller reads it from the archive).
   *
   * Same guard as /send, on purpose: these reach other people's chats from the
   * owner's number. The key is always `fromMe: true`, so only our own messages
   * can be targeted. Delete-for-everyone and edit carry WhatsApp-imposed time
   * limits that are NOT enforced here; the socket's refusal surfaces as 502.
   * `ready` returns the 400 text for a bad body, else null; `act` talks to the
   * socket.
   */
  const ACTIONS = {
    delete: {
      ready: () => null,
      act: (sock, jid, key) => sock.sendMessage(jid, { delete: key }),
    },
    edit: {
      ready: (b) => (typeof b.text === 'string' && b.text.trim() ? null : 'text is required'),
      act: (sock, jid, key, b) => sock.sendMessage(jid, { text: b.text, edit: key }),
      meta: (b) => ({ text: b.text }),
    },
    react: {
      // '' is the removal signal, so only a missing / non-string emoji is a bug.
      ready: (b) => (typeof b.emoji === 'string' ? null : 'emoji is required (empty string removes the reaction)'),
      act: (sock, jid, key, b) => sock.sendMessage(jid, { react: { text: b.emoji, key } }),
    },
    'delete-for-me': {
      ready: (b) => (Number.isFinite(b.timestamp) && b.timestamp > 0 ? null : 'timestamp is required (epoch seconds of the message)'),
      act: (sock, jid, key, b) => sock.chatModify({ deleteForMe: { deleteMedia: false, key, timestamp: b.timestamp } }, jid),
    },
  };

  for (const [action, spec] of Object.entries(ACTIONS)) {
    router.post(`/whatsapp/${action}`, withErrorHandler(`whatsapp ${action}`, async (req, res) => {
      const wa = requireWhatsApp(res);
      if (!wa) return;

      const body = req.body || {};
      const { recipient, id } = body;
      const confirm = body.confirm === true;
      const allowUnknown = body.allow_unknown === true;
      if (!recipient || typeof recipient !== 'string') {
        return res.status(400).json({ ok: false, error: 'recipient is required' });
      }
      if (!id || typeof id !== 'string') {
        return res.status(400).json({ ok: false, error: 'id is required' });
      }
      const problem = spec.ready(body);
      if (problem) return res.status(400).json({ ok: false, error: problem });

      const meta = { action, messageId: id, ...(spec.meta ? spec.meta(body) : {}) };
      const guard = guardFor(wa);
      const verdict = guard.check({ recipient, confirm, allowUnknown });
      if (!verdict.ok) return refuse(res, guard, verdict, meta);

      if (!wa.sock?.user) {
        return res.status(503).json({ ok: false, error: 'WhatsApp is not connected -- link a device first' });
      }

      try {
        await spec.act(wa.sock, verdict.jid, { remoteJid: verdict.jid, fromMe: true, id }, body);
      } catch (err) {
        guard.record({ ...verdict, ok: false, reason: 'send_failed' }, { ...meta, error: err.message });
        return res.status(502).json({ ok: false, reason: 'send_failed', error: err.message });
      }

      guard.record(verdict, meta);
      res.json({ ok: true, jid: verdict.jid, name: verdict.name, id });
    }));
  }

  return router;
}
