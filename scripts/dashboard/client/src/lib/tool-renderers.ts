/**
 * Tool display registry for the agent activity UI.
 *
 * Maps a tool NAME (case-insensitive) to a display KIND, and builds a short
 * one-line input summary per kind. Adding a new harness (opencode, ...) means
 * adding its tool NAMES to `TOOL_KIND_TABLE` below -- never new code here or
 * in `components/chat/AgentActivity.tsx`, which reads only `toolKindOf` and
 * `toolInputSummary`.
 */

export type ToolKind = 'shell' | 'file-read' | 'file-write' | 'file-edit' | 'list' | 'search' | 'chat-control' | 'generic';

const TOOL_KIND_TABLE: Record<string, ToolKind> = {
  // shell
  bash: 'shell',
  // file-read
  read: 'file-read',
  // file-write
  write: 'file-write',
  // file-edit
  edit: 'file-edit',
  multiedit: 'file-edit',
  // list
  ls: 'list',
  glob: 'list',
  // search
  grep: 'search',
  find: 'search',
};

/** Case-insensitive tool-name -> display kind. Unknown names are 'generic'. Never throws. */
export function toolKindOf(name: unknown): ToolKind {
  if (typeof name !== 'string' || !name) return 'generic';
  const lower = name.toLowerCase();
  // The Claude lane exposes the pi tool as `mcp__<server>__chat_control`.
  if (lower.endsWith('chat_control')) return 'chat-control';
  return TOOL_KIND_TABLE[lower] ?? 'generic';
}

const SUMMARY_MAX_CHARS = 160;

function truncate(text: string): string {
  return text.length > SUMMARY_MAX_CHARS ? `${text.slice(0, SUMMARY_MAX_CHARS)}...` : text;
}

function stringField(input: unknown, keys: string[]): string | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const record = input as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value) return value;
  }
  return undefined;
}

function jsonHead(input: unknown): string {
  try {
    const json = JSON.stringify(input);
    return truncate(typeof json === 'string' ? json : String(input));
  } catch {
    return truncate(String(input));
  }
}

function chatControlSummary(input: unknown): string | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const record = input as Record<string, unknown>;
  let head: string;
  if (record.action === 'new_chat') head = 'fresh chat';
  else if (record.action === 'fork') head = 'fork';
  else if (record.action === 'rewind') head = `rewind ${record.count || 1}`;
  else return undefined;
  return `${head} after this reply${record.carry_summary ? ' (with summary)' : ''}`;
}

/**
 * A short one-line summary of a tool's input for the collapsed row.
 * shell -> the command; file kinds -> the path; search -> the pattern;
 * anything else (or a shape that does not match) -> a compact JSON head.
 * Never throws, whatever `input` is (null, a string, an array, circular).
 */
export function toolInputSummary(kind: ToolKind, input: unknown): string {
  try {
    if (input == null) return '';
    if (typeof input === 'string') return truncate(input);

    switch (kind) {
      case 'shell': {
        const command = stringField(input, ['command', 'cmd']);
        if (command) return truncate(command);
        break;
      }
      case 'file-read':
      case 'file-write':
      case 'file-edit':
      case 'list': {
        const path = stringField(input, ['path', 'file_path', 'filePath', 'pattern']);
        if (path) return truncate(path);
        break;
      }
      case 'search': {
        const pattern = stringField(input, ['pattern', 'query']);
        if (pattern) return truncate(pattern);
        break;
      }
      case 'chat-control': {
        const summary = chatControlSummary(input);
        if (summary) return summary;
        break;
      }
      default:
        break;
    }
    return jsonHead(input);
  } catch {
    return '';
  }
}
