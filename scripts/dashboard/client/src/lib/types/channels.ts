// Channel configuration types
export interface TelegramGroupSettings {
  enabled: boolean;
  requireMention: boolean;
  name: string;
}

export interface TelegramConfig {
  enabled: boolean;
  bot_token: string;
  allowed_user_ids: number[];
  send_typing_action: boolean;
  groups: {
    allowlist: number[];
    settings: Record<string, TelegramGroupSettings>;
  };
}

export interface TelegramTestResult {
  ok: boolean;
  error?: string;
  bot?: {
    id: number;
    username: string;
    first_name: string;
    is_bot: boolean;
  };
}

export interface WhatsAppGroupSettings {
  enabled: boolean;
  requireMention: boolean;
  name: string;
}

export interface WhatsAppConfig {
  enabled: boolean;
  session_path: string;
  allowed_user_ids: string[];
  send_typing_action: boolean;
  groups: {
    allowlist: string[];
    settings: Record<string, WhatsAppGroupSettings>;
  };
  notifications?: {
    enabled: boolean;
    default_chat_id: string | null;
    notify_on_task_complete: boolean;
    notify_on_task_failure: boolean;
    notify_priorities: string[];
    rate_limit_per_minute: number;
  };
}

export interface WhatsAppTestResult {
  ok: boolean;
  error?: string;
  connection?: {
    connected: boolean;
    phone_number: string;
    name: string;
    message: string;
  };
}

/** Mirrors the state machine in `server/lib/whatsapp-pairing.js`. */
export type WhatsAppPairingStatus =
  | 'idle'
  | 'connecting'
  | 'awaiting_scan'
  | 'paired'
  | 'disconnected'
  | 'logged_out'
  | 'error';

export interface WhatsAppPairingState {
  status: WhatsAppPairingStatus;
  /** The raw Baileys code. Render `qrDataUrl` instead -- this is here for debugging. */
  qr: string | null;
  /** How many times the code was reissued in this attempt. */
  qrCount: number;
  phone: string | null;
  name: string | null;
  error: string | null;
  lastDisconnectCode: number | null;
  startedAt: number | null;
  qrAt: number | null;
}

/** The server-authored copy for the current state. The client does not reword it. */
export interface WhatsAppPairingView {
  headline: string;
  detail: string;
  tone: 'neutral' | 'success' | 'warning' | 'error';
}

export interface WhatsAppPairingResponse {
  ok: boolean;
  state: WhatsAppPairingState;
  view: WhatsAppPairingView;
  /** A rendered PNG data URL, or null when there is no code to show. */
  qrDataUrl: string | null;
}
