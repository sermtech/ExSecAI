import { useState, type FormEvent } from 'react';
import { Circle, CircleCheck, Pencil, Plus, Undo2 } from 'lucide-react';
import { HomeSection } from './HomeSection';
import { ASIDE_LINK, EXTERNAL_LINK, HOME_LIST, HOME_ROW, HOME_ROW_HOLDER } from './home-ui';
import { AccountNotes, EmptyRow, GoogleAside, MoreLine, PanelBody, RowError } from './TodayBits';
import { GOOGLE_TASKS_URL, dueLabel, sliceRows, taskHref } from './today-model';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Icon } from '../ui/Icon';
import { Field, Input, Select } from '../ui/Field';
import { HOVER_REVEAL, TOUCH_HIT } from '../ui/touch';
import { useHomeTaskCommands } from '../../hooks/useHome';
import { serverErrorMessage } from '../../hooks/useWorkflowContext';
import type { HomeGoogle, HomeSnapshot, HomeTask, HomeTaskPatch } from '../../lib/types/home';

/**
 * Google Tasks after the owner's filters (the server sorts: overdue, by due
 * date, undated). Editable from Home (D6, AC7): tick completes the task in
 * Google and the row then says "Completed" with Undo (reopens it); the pencil
 * edits the title and due date; "Add a task" writes a new one to a chosen
 * list. Every write changes the row AT ONCE and puts back the old row with the
 * server's reason if Google refuses. Each row's title opens the task in Google.
 */
export function TasksPanel({ snap, failed, rows, now }: {
  snap: HomeSnapshot | undefined;
  failed: boolean;
  rows: number;
  now: Date;
}) {
  return (
    <HomeSection title="Tasks" aside={snap && <GoogleAside what="Google Tasks" google={snap.google} now={now} />}>
      <PanelBody snap={snap} failed={failed} rows={Math.min(rows, 3)}>
        {(s) => <Tasks google={s.google} rows={rows} now={now} />}
      </PanelBody>
    </HomeSection>
  );
}

function Tasks({ google, rows, now }: { google: HomeGoogle; rows: number; now: Date }) {
  const cmd = useHomeTaskCommands();
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Rows with a write in flight. The row is optimistic, so Undo appears at once;
  // an Undo sent before the tick lands would be overtaken by it (found live).
  const [writing, setWriting] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const { shown, more } = sliceRows(google.tasks, rows);
  const hiddenMore = Math.max(0, google.tasksTotal - google.tasks.length) + more;

  const write = async (t: HomeTask, patch: Omit<HomeTaskPatch, 'account' | 'listId'>, verb: string) => {
    setErrors(({ [t.id]: _gone, ...rest }) => rest);
    setWriting((w) => new Set(w).add(t.id));
    try {
      await cmd.patch(t.id, { account: t.account, listId: t.listId, ...patch });
      return true;
    } catch (err) {
      setErrors((e) => ({ ...e, [t.id]: `Couldn't ${verb}: ${serverErrorMessage(err)}` }));
      return false;
    } finally {
      setWriting((w) => { const n = new Set(w); n.delete(t.id); return n; });
    }
  };

  return (
    <>
      <AccountNotes accounts={google.accounts} now={now} />
      {shown.length === 0
        ? <EmptyRow>No open tasks.</EmptyRow>
        : (
          <div className={HOME_LIST}>
            {shown.map((t) => (
              <div key={t.id}>
                {editing === t.id
                  ? <TaskEditor task={t} onCancel={() => setEditing(null)} onSave={async (patch) => {
                      setEditing(null);
                      await write(t, patch, 'save the task');
                    }} />
                  : <TaskRow
                      task={t}
                      now={now}
                      pending={cmd.isPendingTemp(t.id)}
                      writing={writing.has(t.id)}
                      onTick={() => write(t, { status: 'completed' }, 'complete it')}
                      onUndo={() => write(t, { status: 'needsAction' }, 'reopen it')}
                      onEdit={() => setEditing(t.id)}
                    />}
                {errors[t.id] && <RowError>{errors[t.id]}</RowError>}
              </div>
            ))}
          </div>
        )}
      {adding && <AddTask google={google} create={cmd.create} onDone={() => setAdding(false)} />}
      <MoreLine>
        {hiddenMore > 0 && <><span className="font-mono tabular-nums">{hiddenMore}</span> more &middot; </>}
        {google.overdueHidden > 0 && <><span className="font-mono tabular-nums">{google.overdueHidden}</span> older overdue hidden &middot; </>}
        {!adding && google.taskLists.length > 0 && (
          <><button type="button" className={ASIDE_LINK} onClick={() => setAdding(true)}>Add a task</button> &middot; </>
        )}
        <a href={GOOGLE_TASKS_URL} {...EXTERNAL_LINK} className={ASIDE_LINK}>Open Google Tasks</a>
      </MoreLine>
    </>
  );
}

function TaskRow({ task: t, now, pending, writing, onTick, onUndo, onEdit }: {
  task: HomeTask;
  now: Date;
  pending: boolean;
  /** A write for this row is in flight: no second write until it settles. */
  writing: boolean;
  onTick: () => void;
  onUndo: () => void;
  onEdit: () => void;
}) {
  const done = t.status === 'completed';
  const due = dueLabel(t.due, now);
  return (
    <div className={`group ${HOME_ROW_HOLDER}`}>
      {done
        ? <span className="grid place-items-center shrink-0 w-6 h-6 coarse:w-11 coarse:h-11"><Icon icon={CircleCheck} size="sm" className="text-ok" /></span>
        : (
          <button
            type="button"
            onClick={onTick}
            disabled={pending || writing}
            aria-label={`Complete ${t.title}`}
            title="Mark complete"
            className={`${TOUCH_HIT} grid place-items-center shrink-0 w-6 h-6 rounded-full text-fg-muted hover:text-fg disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-accent`}
          >
            <Icon icon={Circle} size="sm" className={due.overdue ? 'text-warn' : ''} />
          </button>
        )}
      <a href={taskHref(t)} {...EXTERNAL_LINK} className="flex-1 min-w-0 flex flex-col justify-center gap-0.5 coarse:self-center coarse:min-h-11 hover:underline underline-offset-2">
        <span className={`truncate text-body ${done ? 'text-fg-muted line-through' : 'text-fg'}`} title={t.title}>{t.title || '(No title)'}</span>
        <span className={`text-cap ${done ? 'text-ok' : due.overdue ? 'text-warn' : 'text-fg-muted'}`}>
          {pending ? 'Adding' : done ? 'Completed' : (
            <>
              {due.word}
              {due.word && due.date && ' '}
              {due.date && <span className="font-mono tabular-nums">{due.date}</span>}
            </>
          )}
        </span>
      </a>
      {done
        ? <Button size="sm" variant="ghost" icon={Undo2} onClick={onUndo} disabled={writing}>Undo</Button>
        : !pending && <IconButton icon={Pencil} label={`Edit ${t.title}`} size="sm" onClick={onEdit} className={HOVER_REVEAL} />}
    </div>
  );
}

function TaskEditor({ task, onSave, onCancel }: {
  task: HomeTask;
  onSave: (patch: { title?: string; due?: string | null }) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(task.title);
  const [due, setDue] = useState(task.due ?? '');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const patch: { title?: string; due?: string | null } = {};
    if (title.trim() !== task.title) patch.title = title.trim();
    if ((due || null) !== task.due) patch.due = due || null;
    if (Object.keys(patch).length === 0) onCancel();
    else onSave(patch);
  };
  return (
    <form onSubmit={submit} className={`${HOME_ROW} flex-wrap`} aria-label={`Edit ${task.title}`}>
      <Input aria-label="Title" value={title} onChange={(e) => setTitle(e.target.value)} required autoFocus className="flex-1 min-w-40" />
      <div className="w-40 shrink-0">
        <Input aria-label="Due date" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
      </div>
      <Button type="submit" size="sm" variant="secondary">Save</Button>
      <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
    </form>
  );
}

const listKey = (account: string, id: string) => `${account}\n${id}`;

function AddTask({ google, create, onDone }: {
  google: HomeGoogle;
  create: ReturnType<typeof useHomeTaskCommands>['create'];
  onDone: () => void;
}) {
  const first = google.taskLists[0];
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [list, setList] = useState(first ? listKey(first.account, first.id) : '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const label = (email: string) => google.accounts.find((a) => a.email === email)?.label ?? email;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const [account, listId] = list.split('\n');
    setError(null);
    setBusy(true);
    try {
      await create({ account, listId, title: title.trim(), due: due || null });
      onDone();
    } catch (err) {
      setError(serverErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} aria-label="Add a task" className="mt-2 px-1 lg:px-2.5 flex flex-col gap-2">
      <Field label="New task">
        <Input value={title} onChange={(e) => setTitle(e.target.value)} required autoFocus />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Field label="Due" className="w-40">
          <Input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        </Field>
        <Field label="List" className="flex-1 min-w-0">
          <Select value={list} onChange={(e) => setList(e.target.value)}>
            {google.taskLists.map((l) => (
              <option key={listKey(l.account, l.id)} value={listKey(l.account, l.id)}>{label(l.account)}: {l.title}</option>
            ))}
          </Select>
        </Field>
      </div>
      {error && <p role="alert" className="text-cap text-err">Couldn&apos;t add it: {error}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="secondary" icon={Plus} loading={busy}>Add</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}
