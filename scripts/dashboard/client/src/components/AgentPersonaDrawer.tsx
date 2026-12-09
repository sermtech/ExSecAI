import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { Check, FileText, Plus, Trash2, X } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, fetchAgent, findingsOf, updateAgent } from '../lib/api';
import type { Agent, AgentFinding } from '../lib/types';
import { AGENT_SETTING_FIELDS } from '../lib/agent-settings';
import {
  PERSONA_SECTIONS, SKILLS_KEY, WAKE_KEYS, applyPersona, parsePersona,
  type PersonaEdit, type PersonaSection, type SectionValue,
} from '../lib/agent-persona';
import { useAgentSkills } from '../hooks/useAgents';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useConfirm } from '../contexts/confirm-context-value';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { Field, Input, Textarea } from './ui/Field';
import { FindingsList } from './AgentEditorModal';

export interface AgentPersonaDrawerProps {
  /** The agent pack's slug. */
  agentName: string;
  onClose: () => void;
  /** "View raw": the host opens the agent editor modal (its Text tab) on the same agent. */
  onViewRaw: () => void;
  /** Open at the Wake-ups section (scrolled into view, cursor in its first field): the "..." menu's
   *  Edit / Set up wake-ups and the agent band's wake button with no wake-ups. */
  focusWake?: boolean;
}

/** What a section shows when the file has none: a list, except the Persona. */
const emptyValue = (name: PersonaSection): SectionValue => (name === 'Persona' ? { kind: 'text', text: '' } : { kind: 'list', items: [] });

const SECTION_HELP: Record<PersonaSection, string> = {
  Persona: 'Who this agent is and how it talks.',
  Goals: 'One goal per row. An owner agent needs at least one with a date (YYYY-MM-DD).',
  Rules: 'One rule per row.',
  'Do without asking': 'What it may do on its own.',
  'Ask me first': 'What it must ask you before doing.',
};

const settingField = (key: string) => AGENT_SETTING_FIELDS.find((f) => f.key === key)!;

function errorText(err: unknown): string {
  if (err instanceof ApiError && typeof err.body?.error === 'string') return err.body.error;
  return err instanceof Error ? err.message : 'Something went wrong';
}

const GROUP = 'flex flex-col gap-2 border-t border-line pt-3';
const HEADING = 'text-note font-semibold text-fg';

/**
 * Edit persona: a side drawer over the chat (a full-screen sheet on a phone) with the agent.md
 * sections a person edits most -- Persona, Goals, Rules, Do without asking, Ask me first, Wake-ups
 * and Skills -- as short fields. Save rebuilds the whole file from the edits
 * (`lib/agent-persona.ts#applyPersona`, which keeps every untouched byte) and sends it through the
 * same `PUT /api/agents/:name` as the raw editor, so a refused pack (400) shows its findings here
 * and nothing is written. The chat behind stays usable on a desktop; focus is held in the drawer.
 */
export default function AgentPersonaDrawer({ agentName, onClose, onViewRaw, focusWake = false }: AgentPersonaDrawerProps) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref, true);
  const [edits, setEdits] = useState<PersonaEdit>({});
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [findings, setFindings] = useState<AgentFinding[] | null>(null);
  // The last save was refused (400): nothing was written.
  const [refused, setRefused] = useState(false);

  const { data: agent, isLoading, error: fetchError } = useQuery({
    queryKey: ['agent', agentName],
    queryFn: () => fetchAgent(agentName),
  });
  const skills = useAgentSkills(agentName);
  const content = agent?.content ?? '';
  const readOnly = agent?.editable === false || agent?.external === true;
  const doc = useMemo(() => parsePersona(content), [content]);

  const next = useMemo(() => {
    try { return { text: applyPersona(content, edits), error: null }; } catch (err) { return { text: content, error: errorText(err) }; }
  }, [content, edits]);
  const dirty = next.text !== content;

  // Once, when the agent has loaded: a later refetch (after Save) never pulls the view back.
  const wakeRef = useRef<HTMLElement>(null);
  const wakeFocused = useRef(false);
  useEffect(() => {
    if (!focusWake || !agent || wakeFocused.current || !wakeRef.current) return;
    wakeFocused.current = true;
    wakeRef.current.scrollIntoView({ block: 'start' });
    wakeRef.current.querySelector('input')!.focus();
  }, [focusWake, agent]);

  const sectionOf = (name: PersonaSection): SectionValue => edits.sections?.[name] ?? doc.sections[name] ?? emptyValue(name);
  const setSection = (name: PersonaSection, value: SectionValue) => {
    setSaved(false);
    setEdits((e) => ({ ...e, sections: { ...e.sections, [name]: value } }));
  };
  const settingOf = (key: string) => edits.settings?.[key] ?? doc.settings[key] ?? '';
  const setSetting = (key: string, value: string) => {
    setSaved(false);
    setEdits((e) => ({ ...e, settings: { ...e.settings, [key]: value } }));
  };

  const save = useMutation({
    mutationFn: (text: string) => updateAgent(agentName, { content: text }),
    onSuccess: (result, text) => {
      // The new text is the server's copy now: show it at once, then let the lists refetch.
      qc.setQueryData<Agent>(['agent', agentName], (old) => (old ? { ...old, content: text } : old));
      qc.invalidateQueries({ queryKey: ['agents'] });
      qc.invalidateQueries({ queryKey: ['agent', agentName] });
      setEdits({});
      setSaveError(null);
      setRefused(false);
      setFindings(result.findings);
      setSaved(true);
    },
    onError: (err: unknown) => {
      setSaved(false);
      const found = findingsOf(err);
      setFindings(found);
      setRefused(found.length > 0);
      setSaveError(found.length > 0 ? null : errorText(err));
    },
  });

  const canSave = !readOnly && dirty && !next.error && !save.isPending;
  const doSave = () => { if (canSave) save.mutate(next.text); };

  const leave = async (then: () => void) => {
    if (dirty && !readOnly && !await confirm({ title: 'Discard unsaved changes?', message: 'Your edits to this persona will be lost.', confirmLabel: 'Discard' })) return;
    then();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A menu or dialog above this one consumed the key (preventDefault): it is not ours.
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      void leave(onClose);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const skillsPath = `/agents/${encodeURIComponent(agentName)}`;
  const approved = (skills.data?.skills ?? []).filter((s) => s.status === 'approved');

  const listEditor = (name: PersonaSection, value: Extract<SectionValue, { kind: 'list' }>) => {
    const set = (items: string[]) => setSection(name, { kind: 'list', items });
    return (
      <ul className="flex flex-col gap-1.5">
        {value.items.map((item, i) => (
          // Rows are only added or removed from a live list, never reordered, so the index is stable enough.
          <li key={i} className="flex items-start gap-1.5">
            {/* A row wraps (a goal is a sentence); a line break would split the bullet, so it becomes a space. */}
            <Textarea
              aria-label={`${name} ${i + 1}`}
              rows={Math.max(2, Math.ceil(item.length / 45))} // grow with the sentence: a clipped goal hides its date
              value={item}
              readOnly={readOnly}
              onChange={(e) => set(value.items.map((x, j) => (j === i ? e.target.value.replace(/\r?\n/g, ' ') : x)))}
              className="resize-none"
            />
            {!readOnly && (
              <IconButton icon={Trash2} label={`Remove ${name} ${i + 1}`} onClick={() => set(value.items.filter((_, j) => j !== i))} />
            )}
          </li>
        ))}
        {!readOnly && (
          <li>
            <Button size="sm" variant="ghost" icon={Plus} aria-label={`Add to ${name}`} onClick={() => set([...value.items, ''])}>Add</Button>
          </li>
        )}
      </ul>
    );
  };

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={`Edit persona: ${agentName}`}
      data-testid="persona-drawer"
      className="fixed inset-0 z-modal flex flex-col bg-surface lg:left-auto lg:w-[28rem] lg:border-l lg:border-line lg:shadow-2xl"
    >
      <div className="flex items-center gap-2 px-4 py-3 border-b border-line shrink-0">
        <span className="min-w-0 flex-1 truncate text-note font-semibold text-fg" title={agentName}>Edit persona: {agentName}</span>
        {saved && (
          <span role="status" className="inline-flex items-center gap-1 text-cap font-medium text-ok">
            <Check aria-hidden="true" className="w-3.5 h-3.5" /> Saved
          </span>
        )}
        {!readOnly && (
          <Button variant={canSave ? 'primary' : 'secondary'} size="sm" onClick={doSave} disabled={!canSave} loading={save.isPending}>
            {save.isPending ? 'Saving...' : 'Save'}
          </Button>
        )}
        <IconButton icon={X} label="Close persona editor" onClick={() => void leave(onClose)} />
      </div>

      {saveError && <div role="alert" className="mx-4 mt-3 px-3 py-2 rounded-lg text-body font-medium border text-err border-err/30">{saveError}</div>}
      {next.error && <div role="alert" className="mx-4 mt-3 px-3 py-2 rounded-lg text-body font-medium border text-err border-err/30">{next.error}</div>}
      {refused && <p role="alert" className="mx-4 mt-3 text-body font-medium text-err">Not saved: {(findings ?? []).filter((f) => f.level === 'error').length} error(s). The file on disk is unchanged.</p>}
      <FindingsList findings={findings ?? (dirty ? [] : agent?.findings ?? [])} />

      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 flex flex-col gap-4">
        {isLoading && <p className="text-body text-fg-2">Loading...</p>}
        {fetchError && <p role="alert" className="text-body text-err">Failed to load agent</p>}
        {agent && (
          <>
            {readOnly && <p className="text-cap text-fg-muted">Read-only: this agent is external{agent.source ? ` (${agent.source})` : ''}.</p>}
            {PERSONA_SECTIONS.map((name) => {
              const value = sectionOf(name);
              return (
                <section key={name} aria-label={name} className={name === 'Persona' ? 'flex flex-col gap-2' : GROUP}>
                  <h3 className={HEADING}>{name}</h3>
                  <p className="text-cap text-fg-muted">{SECTION_HELP[name]}{value.kind === 'text' && name !== 'Persona' ? ' Written as text in this file.' : ''}</p>
                  {value.kind === 'list' ? listEditor(name, value) : (
                    <Textarea
                      aria-label={name}
                      rows={name === 'Persona' ? 6 : 4}
                      value={value.text}
                      readOnly={readOnly}
                      onChange={(e) => setSection(name, { kind: 'text', text: e.target.value })}
                    />
                  )}
                </section>
              );
            })}

            <section ref={wakeRef} aria-label="Wake-ups" className={GROUP}>
              <h3 className={HEADING}>Wake-ups</h3>
              {WAKE_KEYS.map((key) => {
                const f = settingField(key);
                return (
                  <Field key={key} label={f.label} help={f.hint}>
                    <Input
                      type={f.type === 'number' ? 'number' : 'text'}
                      value={settingOf(key)}
                      readOnly={readOnly}
                      onChange={(e) => setSetting(key, e.target.value)}
                    />
                  </Field>
                );
              })}
            </section>

            <section aria-label="Skills" className={GROUP}>
              <h3 className={HEADING}>Skills</h3>
              <Field label={settingField(SKILLS_KEY).label} help={settingField(SKILLS_KEY).hint}>
                <Input value={settingOf(SKILLS_KEY)} readOnly={readOnly} onChange={(e) => setSetting(SKILLS_KEY, e.target.value)} />
              </Field>
              <div className="text-cap text-fg-2">
                <p className="font-medium">Own approved skills</p>
                {approved.length > 0 ? (
                  <ul data-testid="own-skills" className="mt-1 flex flex-col gap-0.5">
                    {approved.map((s) => <li key={s.name} title={s.description}><span className="font-mono">{s.name}</span></li>)}
                  </ul>
                ) : <p className="text-fg-muted">None yet.</p>}
                <Link to={skillsPath} onClick={(e) => { e.preventDefault(); void leave(() => { onClose(); navigate(skillsPath); }); }} className="mt-1 inline-flex items-center min-h-8 coarse:min-h-11 underline text-accent">
                  Manage skills on the agent page
                </Link>
              </div>
            </section>
          </>
        )}
      </div>

      <div className="flex items-center gap-2 px-4 py-2 border-t border-line shrink-0 text-cap text-fg-muted">
        <Button variant="ghost" size="sm" icon={FileText} onClick={() => void leave(onViewRaw)}>View raw</Button>
      </div>
    </div>,
    document.body,
  );
}
