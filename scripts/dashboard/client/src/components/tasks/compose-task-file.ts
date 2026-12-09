/**
 * The task FILE the New task page writes (TASKS-07).
 *
 * The page edits only the instructions; the title line comes from the typed
 * name and the Priority line from the segmented control. Before this, "Blank"
 * pre-filled a commented reference scaffold whose `# Task: My Task` line was
 * written as-is, so every new task was titled "My Task" whatever name was typed,
 * and a duplicate kept its source's title, giving two identical rows.
 *
 * - A body with a `# Task:` line (a template, a duplicate, the reference
 *   scaffold) keeps its frontmatter; only that line and `Priority:` change.
 * - A body without one (Blank) gets `# Task: <name>`, `Status: Pending` and the
 *   priority, then a blank line, then the instructions.
 */
export const PRIORITIES = ['Low', 'Medium', 'High'] as const;
export type Priority = (typeof PRIORITIES)[number];

const TITLE_LINE = /^# Task:.*$/m;
const PRIORITY_LINE = /^Priority:.*$/m;
const STATUS_LINE = /^(Status:.*)$/m;

/** The `Priority:` a template or a duplicated file declares, if it is one of ours. */
export function priorityOf(content: string): Priority | null {
  const m = content.match(/^Priority:\s*(\w+)\s*$/m);
  const value = m?.[1];
  return (PRIORITIES as readonly string[]).includes(value ?? '') ? (value as Priority) : null;
}

export function composeTaskFile({ title, priority, body, model, context, workspace, access }: {
  title: string;
  priority: Priority;
  body: string;
  /** Adds `Model:` (after `Agent:` when present, else after `Status:`). */
  model?: string | null;
  /** Adds `Context:` after `Status:` unless it is "default". */
  context?: string | null;
  /** With `access`, adds `Workspace:` and `Access:` after `Status:`; one alone adds nothing. */
  workspace?: string | null;
  access?: 'read-only' | 'full' | null;
}): string {
  const name = title.trim();
  let text: string;
  if (TITLE_LINE.test(body)) {
    text = body.replace(TITLE_LINE, `# Task: ${name}`);
  } else {
    const instructions = body.trim() ? `${body.trimEnd()}\n` : '';
    text = `# Task: ${name}\nStatus: Pending\n\n${instructions}`;
  }

  if (PRIORITY_LINE.test(text)) text = text.replace(PRIORITY_LINE, `Priority: ${priority}`);
  else if (STATUS_LINE.test(text)) text = text.replace(STATUS_LINE, `$1\nPriority: ${priority}`);
  else text = text.replace(TITLE_LINE, `$&\nPriority: ${priority}`);

  if (model) {
    if (/^Agent:/m.test(text)) text = text.replace(/^(Agent:.+)$/m, `$1\nModel: ${model}`);
    else if (STATUS_LINE.test(text)) text = text.replace(STATUS_LINE, `$1\nModel: ${model}`);
  }
  if (context && context !== 'default' && STATUS_LINE.test(text)) {
    text = text.replace(STATUS_LINE, `$1\nContext: ${context}`);
  }
  if (workspace && access && STATUS_LINE.test(text)) {
    text = text.replace(STATUS_LINE, `$1
Workspace: ${workspace}
Access: ${access}`);
  }
  return text;
}
