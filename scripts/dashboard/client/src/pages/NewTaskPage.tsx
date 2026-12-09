import { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, ChevronDown, Check, FileText, LayoutTemplate, Copy, Search } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useCreateTask, useTask, useTasks } from '../hooks/useTasks';
import { useProjects } from '../hooks/useProjects';
import { fetchAgents, fetchSkills, fetchTemplates } from '../lib/api';
import { insertReferenceIntoContent } from '../lib/taskContentUtils';
import type { TaskTemplate } from '../lib/types';
import MarkdownEditor from '../components/markdown/MarkdownEditor';
import QuickInsertPalette from '../components/QuickInsertPalette';
import ModelPicker from '../components/ModelPicker';
import { useModels } from '../hooks/useModels';
import { Button } from '../components/ui/Button';
import { Field, Input, Select } from '../components/ui/Field';
import WorkspaceAccessSelect, { type WorkspaceAccessValue } from '../components/WorkspaceAccessSelect';
import { Icon } from '../components/ui/Icon';
import { MENU_ROW } from '../components/ui/OverflowMenu';
import { DropdownMenu } from '../components/DropdownMenu';
import { SEG_ITEM, segItemState, Segmented } from '../components/tasks/Segmented';
import { composeTaskFile, priorityOf, PRIORITIES, type Priority } from '../components/tasks/compose-task-file';
import { projectLabel } from '../components/tasks/projects';
import { getDisplayName } from '../lib/format';

// Same look as Field's own label, for the blocks whose control is not a single
// Field input (start-from, ModelPicker, the markdown editor).
const BLOCK_LABEL = 'block text-body font-medium text-fg-2 mb-1';

interface InlineTemplate {
  readonly name: string;
  readonly content: string;
}

const TASK_TEMPLATES: Readonly<Record<string, InlineTemplate>> = {
  'Morning Briefing': {
    name: 'Morning Briefing',
    content: `# Task: Morning Briefing
Status: Pending
Priority: High
Agent: briefing-compiler
Skills: google-all
Schedule: daily 8:00 AM
Max Subagents: 5
Max Steps Per Subagent: 25

## Description
Generate a comprehensive morning briefing covering:
1. Unread/important emails from the last 24 hours (Gmail)
2. Today's calendar events (Google Calendar)
3. Pending Google Tasks
4. Overdue commitments from events log

## Deliverables
- morning-briefing.md (structured briefing document)
`,
  },
  'Email Triage': {
    name: 'Email Triage',
    content: `# Task: Email Triage
Status: Pending
Priority: High
Agent: email-specialist
Skills: google-all
Schedule: every 2 hours
Max Subagents: 3
Max Steps Per Subagent: 20

## Description
Scan inbox for unread messages, categorize by urgency, draft replies for emails needing response, and detect commitment phrases.

## Deliverables
- email-triage-report.md (categorized email summary)
`,
  },
  'Daily Digest': {
    name: 'Daily Digest',
    content: `# Task: Daily Digest
Status: Pending
Priority: Medium
Agent: email-specialist
Skills: google-all
Schedule: daily 5:30 PM
AllowedActions: send_gmail_message

## Description
Compile end-of-day summary:
1. Tasks completed today with outcomes
2. Tasks that failed (include error details)
3. Pending approval items (drafts awaiting review)
4. Overdue commitments
5. Cost summary for today

Send digest via email to user.

## Deliverables
- daily-digest.md (compiled summary)
`,
  },
  'Calendar Audit': {
    name: 'Calendar Audit',
    content: `# Task: Calendar Audit
Status: Pending
Priority: Medium
Agent: calendar-analyst
Skills: google-all
Schedule: daily 7:00 AM

## Description
Review today's calendar for conflicts, preference violations, and improvement opportunities.

## Deliverables
- calendar-audit.md (issues and suggestions)
`,
  },
  'News Monitor': {
    name: 'News Monitor',
    content: `# Task: News Monitor
Status: Pending
Priority: Low
Agent: research-analyst
Skills: smart-crawler
Schedule: daily 12:00 PM

## Description
Search for updates on monitored topics from watched_topics.json.
Produce a digest of relevant findings.

## Deliverables
- news-digest.md (topic-organized findings)
`,
  },
  // The commented scaffold of every field, for reference. It used to BE "Blank",
  // and rendered as headings that read like live settings (TASKS-07).
  'Reference': {
    name: 'Reference (every field)',
    content: `# Task: My Task
Status: Pending
Priority: Medium
# Agent: <name from AGENTS/> -- optional; omit for no persona
# AllowedActions: approve, reject, edit

# --- Scheduling ---
# Schedule: daily 8:00 AM
# Active Hours: 07:00-20:00
# Active Days: Mon,Tue,Wed,Thu,Fri
# Catch Up: true

# --- Agent Controls ---
# Skills: google-all, smart-crawler
# Max Subagents: 3
# Max Steps Per Subagent: 10
# Timeout: 60

# --- Multi-Agent Collaboration ---
# Multi Agent: true
# Collaboration: sequential
#   Values: sequential, parallel, consensus, brainstorm, hierarchical

# --- Retry Logic ---
# Retry: 3
# Retry Backoff: exponential
#   Values: exponential, linear, fixed
# Retry Delay: 30s

# --- Evaluation & Quality ---
# Skip Evaluation: false
# Plan Hierarchically: false

# --- Task Chaining & Dependencies ---
# Chain: step-one.md -> step-two.md -> step-three.md
# Depends On: other-task.md
# Uses Output: true

# Max Tokens: 100000
# Max Concurrency: 1
# Require Confirmation: false
# Blocks: downstream-task.md

## Description
Describe what this task should do.

## Deliverables
- output.md
`,
  },
} as const;

const BLANK = 'Blank';

/**
 * The "Duplicate a task" list with a search field (TASKS-28): the menu was 70
 * unsearchable rows. Focus starts in the field; Down reaches the rows (the
 * menu's own arrow keys).
 */
function DuplicateChooser({ tasks, onPick }: {
  tasks: ReadonlyArray<{ name: string; label: string }>;
  onPick: (name: string) => void;
}) {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  // After the menu's own open effect, which focuses its first item.
  useEffect(() => {
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, []);
  const q = query.trim().toLowerCase();
  const shown = q ? tasks.filter(t => (t.label + ' ' + t.name).toLowerCase().includes(q)) : tasks;
  return (
    <div>
      <div className="relative px-2 pt-1 pb-2">
        <Icon icon={Search} size="xs" className="absolute left-4.5 top-1/2 -translate-y-1/2 -mt-0.5 text-fg-muted pointer-events-none" />
        <Input
          ref={inputRef}
          type="search"
          aria-label="Search tasks to duplicate"
          placeholder="Search tasks"
          value={query}
          onChange={e => setQuery(e.target.value)}
          className="pl-7"
        />
      </div>
      <div className="max-h-72 overflow-y-auto">
        {shown.length === 0 && (
          <div className="px-3 py-2 text-body text-fg-muted">{tasks.length === 0 ? 'No tasks yet' : 'No task matches'}</div>
        )}
        {shown.map(t => (
          <button
            key={t.name}
            type="button"
            role="menuitem"
            title={t.label}
            onClick={() => onPick(t.name)}
            className={`${MENU_ROW} text-fg-2`}
          >
            <span className="truncate">{t.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export default function NewTaskPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const duplicateFrom = searchParams.get('duplicate');
  const { data: duplicateTask } = useTask(duplicateFrom || '');
  const createMutation = useCreateTask();
  const { data: projects } = useProjects();
  const { data: agents } = useQuery({ queryKey: ['agents'], queryFn: fetchAgents });
  const { data: skills } = useQuery({ queryKey: ['skills'], queryFn: fetchSkills });
  const { data: templates } = useQuery({ queryKey: ['templates'], queryFn: fetchTemplates });
  const { data: allTasks } = useTasks();

  const { models } = useModels();
  const [title, setTitle] = useState('');
  // Blank is blank: empty instructions. The title and Priority lines are
  // written from the name field and the Priority control on Create.
  const [content, setContent] = useState('');
  /** A TASK_TEMPLATES key, BLANK, or null once content came from elsewhere. */
  const [selectedTemplate, setSelectedTemplate] = useState<string | null>(BLANK);
  const [priority, setPriority] = useState<Priority>('Medium');
  const [selectedProject, setSelectedProject] = useState('General');
  const [showPalette, setShowPalette] = useState(false);
  const [selectedModel, setSelectedModel] = useState<string | null>(null);
  const [selectedContext, setSelectedContext] = useState<string>('default');
  const [runInside, setRunInside] = useState<WorkspaceAccessValue>({});

  // Pre-select project from URL param
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const projectParam = searchParams.get('project');
    if (projectParam && !duplicateFrom) {
      setSelectedProject(projectParam);
    }
  }, [searchParams, duplicateFrom]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Keyboard handler for Cmd+I / Ctrl+I (QuickInsertPalette)
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'i') {
        e.preventDefault();
        setShowPalette(true);
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, []);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (duplicateTask) {
      const baseName = duplicateTask.name.includes('/')
        ? duplicateTask.name.split('/').pop()!
        : duplicateTask.name;
      setTitle(baseName.replace('.md', '') + '-copy');
      setContent(duplicateTask.content);
      setPriority(priorityOf(duplicateTask.content) ?? 'Medium');
      if (duplicateTask.project && duplicateTask.project !== 'General') {
        setSelectedProject(duplicateTask.project);
      }
    }
  }, [duplicateTask]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const handleTemplateChange = (name: string) => {
    setSelectedTemplate(name);
    if (name === BLANK) {
      setContent('');
      return;
    }
    const template = TASK_TEMPLATES[name];
    if (!template) throw new Error(`Unknown task template: ${name}`);
    setContent(template.content);
    setPriority(priorityOf(template.content) ?? 'Medium');
    if (name !== 'Reference' && !title) {
      setTitle(name.toLowerCase().replace(/\s+/g, '-'));
    }
  };

  const sanitizeFilename = (t: string) =>
    t.trim().replace(/[^a-zA-Z0-9-_ ]/g, '').replace(/\s+/g, '-').toLowerCase();

  const handleCreate = async () => {
    if (!title.trim()) return;
    const fileName = sanitizeFilename(title);
    const project = selectedProject !== 'General' ? selectedProject : undefined;
    const finalContent = composeTaskFile({
      title, priority, body: content, model: selectedModel, context: selectedContext,
      workspace: runInside.workspace, access: runInside.access,
    });
    await createMutation.mutateAsync({ name: fileName + '.md', content: finalContent, project });
    if (project) {
      navigate(`/tasks/by-name/${project}/${fileName}.md`);
    } else {
      navigate(`/tasks/${encodeURIComponent(fileName + '.md')}`);
    }
  };

  const insertReference = (type: 'agent' | 'skill', name: string) => {
    setContent(insertReferenceIntoContent(content, type, name));
  };

  const handleTemplateInsert = (template: TaskTemplate) => {
    setContent(template.content);
    setPriority(priorityOf(template.content) ?? priority);
    setSelectedTemplate(null); // Clear the template selector
    if (!title) {
      setTitle(template.title.toLowerCase().replace(/\s+/g, '-'));
    }
    setShowPalette(false);
  };

  const fromTemplate = selectedTemplate !== null && selectedTemplate !== BLANK;
  const duplicable = (allTasks ?? [])
    .filter(t => t.type !== 'prompt')
    .map(t => ({ name: t.name, label: t.title || getDisplayName(t.name) }))
    .sort((a, b) => a.label.localeCompare(b.label));

  return (
    <div className="space-y-5 max-w-4xl mx-auto">
      {/* Header: Cancel + the page's one accent action. */}
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-heading font-semibold">New task</h1>
        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={() => navigate(-1)}>Cancel</Button>
          <Button
            variant="primary"
            onClick={handleCreate}
            disabled={!title.trim()}
            loading={createMutation.isPending}
          >
            {createMutation.isPending ? 'Creating...' : 'Create task'}
          </Button>
        </div>
      </div>

      {/* Start from: Blank (the commented scaffold), a template, or a copy of
          an existing task (which prefills through ?duplicate=). */}
      <div role="group" aria-labelledby="new-task-start-label">
        <div id="new-task-start-label" className={BLOCK_LABEL}>Start from</div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            aria-pressed={selectedTemplate === BLANK && !duplicateFrom}
            onClick={() => handleTemplateChange(BLANK)}
            className={`${SEG_ITEM} ${segItemState(selectedTemplate === BLANK && !duplicateFrom)}`}
          >
            <Icon icon={FileText} size="sm" />Blank
          </button>
          <DropdownMenu
            title="Templates"
            panelClassName="w-56"
            trigger={
              <button
                type="button"
                aria-pressed={fromTemplate}
                aria-label={fromTemplate ? `Template: ${TASK_TEMPLATES[selectedTemplate!]?.name ?? selectedTemplate}` : 'Template'}
                className={`${SEG_ITEM} ${segItemState(fromTemplate)}`}
              >
                <Icon icon={LayoutTemplate} size="sm" />
                {fromTemplate ? TASK_TEMPLATES[selectedTemplate!]?.name ?? selectedTemplate : 'Template'}
                <Icon icon={ChevronDown} size="xs" />
              </button>
            }
          >
            {close => Object.keys(TASK_TEMPLATES).map(name => (
              <button
                key={name}
                type="button"
                role="menuitemradio"
                aria-checked={selectedTemplate === name}
                onClick={() => { handleTemplateChange(name); close(); }}
                className={`${MENU_ROW} justify-between ${selectedTemplate === name ? 'text-fg font-medium' : 'text-fg-2'}`}
              >
                <span>{TASK_TEMPLATES[name].name}</span>
                {selectedTemplate === name && <Icon icon={Check} />}
              </button>
            ))}
          </DropdownMenu>
          <DropdownMenu
            title="Duplicate a task"
            panelClassName="w-72"
            trigger={
              <button
                type="button"
                aria-pressed={!!duplicateFrom}
                aria-label={duplicateFrom ? `Duplicating ${getDisplayName(duplicateFrom)}` : 'Duplicate a task'}
                className={`${SEG_ITEM} ${segItemState(!!duplicateFrom)}`}
              >
                <Icon icon={Copy} size="sm" />
                <span className="truncate max-w-[14rem]">{duplicateFrom ? getDisplayName(duplicateFrom) : 'Duplicate a task'}</span>
                <Icon icon={ChevronDown} size="xs" />
              </button>
            }
          >
            {close => (
              <DuplicateChooser
                tasks={duplicable}
                onPick={name => { navigate(`/tasks/new?duplicate=${encodeURIComponent(name)}`); close(); }}
              />
            )}
          </DropdownMenu>
        </div>
      </div>

      {/* Title input */}
      <Field label="Task name" help={`Saved as ${sanitizeFilename(title) || 'my-task'}.md`}>
        <Input
          type="text"
          value={title}
          onChange={e => setTitle(e.target.value)}
          placeholder="What should get done?"
        />
      </Field>

      <div className="grid gap-4 md:grid-cols-2">
        {/* Project */}
        {projects && projects.length > 0 && (
          <Field label="Project">
            <Select value={selectedProject} onChange={e => setSelectedProject(e.target.value)}>
              {!projects.some(p => p.name === selectedProject) && <option value={selectedProject}>{projectLabel(selectedProject)}</option>}
              {projects.map(p => <option key={p.name} value={p.name}>{projectLabel(p.name)}</option>)}
            </Select>
          </Field>
        )}

        {/* Priority (prototype): three words, the pressed one neutral (C1). */}
        <div className="min-w-0">
          <div className={BLOCK_LABEL}>Priority</div>
          <Segmented<Priority>
            label="Priority"
            options={PRIORITIES.map(p => ({ value: p, label: p }))}
            value={priority}
            onChange={setPriority}
          />
        </div>

        {/* Model override */}
        <div className="min-w-0">
          <div className={BLOCK_LABEL}>Model</div>
          <ModelPicker
            value={selectedModel}
            onChange={setSelectedModel}
            models={models}
            placeholder="Use global default"
          />
          <p className="text-cap text-fg-muted mt-1">Adds a Model: line to the task when it is created.</p>
        </div>

        {/* Context Profile */}
        <Field label="Context profile" help={'Which memory files are injected. "Default" uses the session-type setting.'}>
          <Select
            value={selectedContext}
            onChange={e => setSelectedContext(e.target.value)}
          >
            <option value="default">Default (from settings)</option>
            <option value="full">Full</option>
            <option value="light">Light</option>
            <option value="none">None</option>
          </Select>
        </Field>

        <WorkspaceAccessSelect value={runInside} onChange={setRunInside} />
      </div>

      {/* Content editor */}
      <div>
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <div className={`${BLOCK_LABEL} mb-0`}>Instructions</div>
          <Button size="sm" variant="ghost" icon={Plus} onClick={() => setShowPalette(true)}>
            Insert agent or skill
            <span className="font-mono text-mini text-fg-muted ml-1 max-sm:hidden">Ctrl I</span>
          </Button>
        </div>
        <MarkdownEditor
          content={content}
          onChange={(val) => setContent(val)}
          height={400}
          modeKey="new-task"
        />
      </div>

      {/* Quick Insert Palette */}
      <QuickInsertPalette
        isOpen={showPalette}
        agents={agents || []}
        skills={skills || []}
        templates={templates || []}
        onClose={() => setShowPalette(false)}
        onInsert={(type, name) => {
          insertReference(type, name);
          setShowPalette(false);
        }}
        onTemplateInsert={handleTemplateInsert}
      />
    </div>
  );
}
