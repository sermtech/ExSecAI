import fs from 'fs';
import path from 'path';

export function parseTaskField(content, key) {
  // `[ \t]*` and NOT `\s*`: \s includes the newline, so an empty field skipped
  // the line break and captured the FOLLOWING line. Live example --
  // `Last Run:` with no value, `Priority: Low` beneath it -- reported
  // lastRun: "Priority: Low", which then fed the next-run arithmetic. An empty
  // value is the normal way to write a recurring task that has never run, so
  // this reached every field, not just this one.
  const regex = new RegExp(`^${key}:[ \\t]*(.*)$`, 'mi');
  const match = content.match(regex);
  // Return null for empty or whitespace-only values to prevent parsing errors
  return match && match[1].trim() ? match[1].trim() : null;
}

/**
 * The header block of a task or prompt file: the run of `Key: value` lines at the
 * top (after an optional `# ` title line), ending at the first line that is not
 * one. `parseTaskField` matches ANY line in the file, so a free-text body line
 * that happens to start with `Access:` would read as a setting; settings that
 * decide where an unattended agent works and what it may touch are read from the
 * header only.
 */
export function headerOf(content) {
  const lines = content.split(/\r?\n/);
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i < lines.length && /^#\s/.test(lines[i])) i++;
  const start = i;
  while (i < lines.length && /^[A-Za-z][\w ]*:/.test(lines[i])) i++;
  return lines.slice(start, i).join('\n');
}

/** Like parseTaskField, but only inside the header block. */
export function parseHeaderField(content, key) {
  return parseTaskField(headerOf(content), key);
}

export function parseTaskOption(content, key, defaultValue = 30) {
  const regex = new RegExp(`^${key}:\\s*(\\d+)`, 'mi');
  const match = content.match(regex);
  return match ? parseInt(match[1], 10) : defaultValue;
}

/**
 * Parse bullet items under the `## Success Criteria` markdown section.
 * Returns [] when the section is absent or contains no bullets. Stops at the
 * next heading (line starting with `#`). Bullets start with `-` or `*`.
 */
export function parseSuccessCriteria(content) {
  if (!content) return [];
  const lines = content.split(/\r?\n/);
  let inSection = false;
  const out = [];
  for (const line of lines) {
    if (/^##\s+Success Criteria\b/i.test(line)) {
      inSection = true;
      continue;
    }
    if (!inSection) continue;
    if (/^#/.test(line)) break; // next heading ends the section
    const m = line.match(/^\s*[-*]\s+(.+?)\s*$/);
    if (m) out.push(m[1]);
  }
  return out;
}


export function extractTitle(content) {
  const match = content.match(/^# (.+)$/m);
  if (!match) return null;
  let title = match[1].trim();
  // Strip leading "Task:" or "Task -" prefix
  title = title.replace(/^Task\s*[:\-]\s*/i, '');
  return title || null;
}

export function parseTaskSummary(name, content) {
  return {
    name,
    title: extractTitle(content) || undefined,
    type: parseTaskField(content, 'Type') || undefined,
    // `Type: automation` names the WORKFLOWS/<name>/ directory holding the graph
    // this task runs. A flat scalar, like `Chain` and `Agent`, because that is
    // what every other pointer field in this frontmatter already is.
    automation: parseTaskField(content, 'Automation') || undefined,
    status: parseTaskField(content, 'Status') || 'Unknown',
    priority: parseTaskField(content, 'Priority') || 'Medium',
    schedule: parseTaskField(content, 'Schedule') || undefined,
    lastRun: parseTaskField(content, 'Last Run') || undefined,
    allowedActions: parseTaskField(content, 'AllowedActions') || undefined,
    agent: parseTaskField(content, 'Agent') || undefined,
    model: parseTaskField(content, 'Model') || undefined,
    skills: parseTaskField(content, 'Skills') || undefined,
    // A registered workspace id (CONFIG/workspaces.json). The agent works in that
    // workspace's folder; resolved in ONE place, core/workspace-registry.js.
    workspace: parseTaskField(content, 'Workspace') || undefined,
    maxSubagents: parseTaskOption(content, 'Max Subagents', 5),
    maxStepsPerSubagent: parseTaskOption(content, 'Max Steps Per Subagent', 15),
    catchUp: parseTaskField(content, 'Catch Up') || undefined,
    // Tier 1A - Agent Roles
    role: parseTaskField(content, 'Agent Role') || parseTaskField(content, 'Role') || undefined,
    // Tier 2A - Evaluation
    evaluationStatus: parseTaskField(content, 'Evaluation Status') || undefined,
    skipEvaluation: parseTaskField(content, 'Skip Evaluation') === 'true' || undefined,
    // Tier 2B - Hierarchical Planning
    planHierarchically: parseTaskField(content, 'Plan Hierarchically') === 'true' || undefined,
    complexWorkflow: parseTaskField(content, 'Complex Workflow') ? true : undefined,
    // Multi-Agent Features
    multiAgent: parseTaskField(content, 'Multi Agent') === 'true' || undefined,
    collaborationPattern: parseTaskField(content, 'Collaboration') || undefined,
    // Task Timeout (minutes)
    timeout: parseTaskOption(content, 'Timeout', 60) || undefined,
    // Retry configuration
    retry: parseTaskOption(content, 'Retry', 0) || undefined,
    retryBackoff: parseTaskField(content, 'Retry Backoff') || undefined,
    retryDelay: parseTaskField(content, 'Retry Delay') || undefined,
    retryAttempt: parseTaskOption(content, 'Retry Attempt', 0) || undefined,
    // Task Chains
    chain: parseTaskField(content, 'Chain') || undefined,
    chainId: parseTaskField(content, 'Chain ID') || undefined,
    usesOutput: parseTaskField(content, 'Uses Output') === 'true' || undefined,
    // Subagents override
    subagentsEnabled: parseTaskField(content, 'Subagents') || undefined,
    // Context Profile override
    context: parseTaskField(content, 'Context') || undefined,
    // Dependencies
    dependsOn: parseDependencies(content),
    // Snippet
    snippet: extractSnippet(content, 150),
  };
}

function extractSnippet(content, maxLen = 150) {
  const lines = content.split('\n');
  let inFrontmatter = true;
  let bodyLines = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (inFrontmatter) {
      // Skip # Task: header, Key: Value lines, ## headers, blank lines
      if (trimmed.startsWith('#') || /^[A-Za-z][A-Za-z\s]*:/.test(trimmed) || trimmed === '') continue;
      inFrontmatter = false;
    }
    if (!inFrontmatter) {
      // Skip markdown headers
      if (trimmed.startsWith('#')) continue;
      if (trimmed === '') { if (bodyLines.length > 0) break; continue; }
      bodyLines.push(trimmed.replace(/\*\*/g, ''));
    }
  }

  const text = bodyLines.join(' ');
  if (!text) return undefined;
  return text.length > maxLen ? text.substring(0, maxLen).replace(/\s+\S*$/, '...') : text;
}

function parseDependencies(content) {
  const depsStr = parseTaskField(content, 'Depends On');
  if (!depsStr) return undefined;
  return depsStr.split(',').map(s => s.trim()).filter(Boolean);
}

export function parseFullTask(name, content, tasksDir) {
  const summary = parseTaskSummary(name, content);
  const baseName = name.replace('.md', '');
  const outputDir = path.join(tasksDir, `${baseName}_output`);

  // Try to load result.json if it exists
  let resultData = undefined;
  const resultJsonPath = path.join(outputDir, 'result.json');
  if (fs.existsSync(resultJsonPath)) {
    try {
      resultData = JSON.parse(fs.readFileSync(resultJsonPath, 'utf8'));
    } catch {
      // Ignore JSON parse errors
    }
  }

  return {
    ...summary,
    content,
    outputDir,
    resultData,
  };
}

/**
 * Set `key` to `newValue`, adding the field after Status if it is absent.
 *
 * `[ \t]*(.*)` and NOT `\s*.+` -- the same newline-crossing defect fixed in
 * parseTaskField, except HERE IT DESTROYED DATA. With `\s*` the match ran past
 * an empty field onto the following line, and the replacement wrote one line
 * where two had been, silently deleting the neighbour. Live shape that armed
 * it, in SELF/memory-reflection.md:
 *
 *     Last Run:
 *     Priority: Low
 *
 * Four production paths stamp Last Run through here on every recurring fire
 * (scheduler.js:156 and :263, task-eligibility.js#rearmRecurringContent,
 * task-fire.js), so the next fire would have taken `Priority: Low` with it.
 */
export function updateFieldInContent(content, key, newValue) {
  const regex = new RegExp(`^(${key}:)[ \\t]*.*$`, 'mi');
  if (regex.test(content)) {
    // A FUNCTION replacer, not a `$1 ${newValue}` template: a value containing `$&`,
    // `$1` or `$'` (a Gmail query, a regex) would be expanded as a replacement pattern.
    return content.replace(regex, (_m, k) => `${k} ${newValue}`);
  }
  // Field doesn't exist, add it after Status line
  return content.replace(/^(Status:[ \t]*.*)$/mi, (_m, status) => `${status}\n${key}: ${newValue}`);
}

/** Drop the field's line entirely. Same one-line bound as above: removing an
 *  EMPTY field must not swallow the line beneath it. */
export function removeFieldFromContent(content, key) {
  const regex = new RegExp(`^${key}:[ \\t]*.*(\\r?\\n|$)`, 'mi');
  return content.replace(regex, '');
}

export function extractBody(content) {
  const lines = content.split('\n');
  let i = 0;
  // Skip frontmatter key: value lines
  while (i < lines.length && /^\w[\w\s]*:/.test(lines[i])) i++;
  // Skip blank lines between frontmatter and body
  while (i < lines.length && !lines[i].trim()) i++;
  // Skip # heading line (title is extracted separately via extractTitle)
  if (i < lines.length && /^#\s+/.test(lines[i])) {
    i++;
    // Skip blank lines after heading
    while (i < lines.length && !lines[i].trim()) i++;
  }
  return lines.slice(i).join('\n').trim();
}

export function slugify(str) {
  return str.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
}

export function buildPromptContent(fields, title, text) {
  const lines = [
    `Status: ${fields.status || 'Pending'}`,
    `Type: prompt`,
    `Priority: ${fields.priority || 'Medium'}`,
    `Agent: ${fields.agent || 'secretary'}`,
    `Prompt ID: ${fields.id}`,
    `Folder: ${fields.folder || 'General'}`,
  ];

  const optionalFields = [
    [fields.description, `Description: ${fields.description}`],
    [fields.tags?.length, `Tags: ${(fields.tags || []).join(', ')}`],
    [fields.workspace, `Workspace: ${fields.workspace}`],
    [fields.workspace && fields.access, `Access: ${fields.access}`],
    [fields.schedule, `Schedule: ${fields.schedule}`],
    [fields.lastRun, `Last Run: ${fields.lastRun}`],
    [fields.lastUsedAt, `Last Used: ${fields.lastUsedAt}`],
  ];
  for (const [condition, line] of optionalFields) {
    if (condition) lines.push(line);
  }

  lines.push('', `# ${title}`, '', text, '');
  return lines.join('\n');
}
