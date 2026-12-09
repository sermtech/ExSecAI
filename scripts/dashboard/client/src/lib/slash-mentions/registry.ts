// A completable item shown in the dropdown
export interface DropdownItem {
  id: string;
  label: string;
  description: string;
  icon: string;
  group?: string;
  action: ItemAction;
}

export type ItemAction =
  | { type: 'insert_text'; text: string }
  | { type: 'send_ws'; msgType: string; payload: Record<string, string> }
  | { type: 'needs_arg'; commandName: string }
  | { type: 'insert_token'; token: string };

// Entity data from hooks (agents, skills, prompts)
export interface EntityData {
  agents: { name: string; role: string }[];
  skills: { name: string; instructions: string }[];
  prompts: { id: string; title: string; text: string }[];
  files: { name: string; path: string }[];
}

// Command definition
export interface CommandDef {
  name: string;
  description: string;
  icon: string;
  getArgs?: (data: EntityData) => DropdownItem[];
  action?: ItemAction;
}

// Mention type definition
export interface MentionTypeDef {
  prefix: string;
  description: string;
  icon: string;
  getItems: (data: EntityData) => DropdownItem[];
}

export const COMMANDS: CommandDef[] = [
  {
    name: 'prompt',
    description: 'Insert a saved prompt',
    icon: 'MessageSquare',
    getArgs: (data) =>
      data.prompts.map((p) => ({
        id: `prompt-${p.id}`,
        label: p.title,
        description: p.text.slice(0, 80) + (p.text.length > 80 ? '...' : ''),
        icon: 'MessageSquare',
        group: 'Prompts',
        action: { type: 'insert_text' as const, text: p.text },
      })),
  },
  {
    name: 'agent',
    description: 'Switch active agent',
    icon: 'Users',
    getArgs: (data) =>
      data.agents.map((a) => ({
        id: `agent-${a.name}`,
        label: a.name,
        description: a.role,
        icon: 'Users',
        group: 'Agents',
        action: { type: 'send_ws' as const, msgType: 'set_agent', payload: { agent: a.name } },
      })),
  },
  {
    name: 'skill',
    description: 'Invoke a skill',
    icon: 'Zap',
    getArgs: (data) =>
      data.skills.map((s) => ({
        id: `skill-${s.name}`,
        label: s.name,
        description: s.instructions.slice(0, 80) + (s.instructions.length > 80 ? '...' : ''),
        icon: 'Zap',
        group: 'Skills',
        action: { type: 'insert_text' as const, text: `Use the ${s.name} skill to ` },
      })),
  },
  {
    name: 'clear',
    description: 'Reset chat session',
    icon: 'RotateCcw',
    action: { type: 'send_ws', msgType: 'new_session', payload: {} },
  },
  {
    name: 'help',
    description: 'Show quick reference',
    icon: 'HelpCircle',
    action: {
      type: 'insert_text',
      text: [
        'Slash commands: /prompt, /agent, /skill, /clear, /help',
        'Mentions: @agent:name, @skill:name, @prompt:title, @file:path',
        'Keyboard: Up/Down to navigate, Enter/Tab to select, Esc to dismiss',
        'Or just ask: "start a fresh chat", "rewind my last message", "fork this chat".',
      ].join('\n'),
    },
  },
];

export const MENTION_TYPES: MentionTypeDef[] = [
  {
    prefix: 'agent',
    description: 'Reference an agent',
    icon: 'Users',
    getItems: (data) =>
      data.agents.map((a) => ({
        id: `m-agent-${a.name}`,
        label: a.name,
        description: a.role,
        icon: 'Users',
        group: 'Agents',
        action: { type: 'insert_token' as const, token: `@agent:${a.name} ` },
      })),
  },
  {
    prefix: 'skill',
    description: 'Reference a skill',
    icon: 'Zap',
    getItems: (data) =>
      data.skills.map((s) => ({
        id: `m-skill-${s.name}`,
        label: s.name,
        description: s.instructions.slice(0, 60),
        icon: 'Zap',
        group: 'Skills',
        action: { type: 'insert_token' as const, token: `@skill:${s.name} ` },
      })),
  },
  {
    prefix: 'prompt',
    description: 'Reference a prompt',
    icon: 'MessageSquare',
    getItems: (data) =>
      data.prompts.map((p) => ({
        id: `m-prompt-${p.id}`,
        label: p.title,
        description: p.text.slice(0, 60),
        icon: 'MessageSquare',
        group: 'Prompts',
        action: { type: 'insert_token' as const, token: `@prompt:${p.title} ` },
      })),
  },
  {
    prefix: 'file',
    description: 'Reference a file',
    icon: 'FileText',
    getItems: (data) =>
      data.files.map((f) => ({
        id: `m-file-${f.path}`,
        label: f.name,
        description: f.path,
        icon: 'FileText',
        group: 'Files',
        action: { type: 'insert_token' as const, token: `@file:${f.path} ` },
      })),
  },
];

export const COMMAND_NAMES = COMMANDS.map((c) => c.name);
export const MENTION_TYPE_NAMES = MENTION_TYPES.map((m) => m.prefix);
