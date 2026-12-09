import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Pencil, Plus, Square, SquareCheck } from 'lucide-react';
import { HomeSection } from './HomeSection';
import { ASIDE_LINK, HOME_LIST, HOME_ROW, HOME_ROW_HOLDER } from './home-ui';
import { EmptyRow, MoreLine, PanelBody, RowError, SourceNote } from './TodayBits';
import { MIDDOT, doneTodoRaw, shortDate, sliceRows, todoHref } from './today-model';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Icon } from '../ui/Icon';
import { Input } from '../ui/Field';
import { HOVER_REVEAL, TOUCH_HIT } from '../ui/touch';
import { useHomeTodoCommands } from '../../hooks/useHome';
import { serverErrorMessage } from '../../hooks/useWorkflowContext';
import type { HomeSnapshot, HomeTodo, HomeTodos } from '../../lib/types/home';

/**
 * The owner's TODO.md (`<DATA_ROOT>/MEMORY/TODO.md`, manager format), open
 * lines newest first. Tick, reopen, edit and add go through the manager CLI on
 * the server (AC8); each answer is the re-read list.
 *
 * A ticked line LEAVES the open list, so its row is kept here, above the list,
 * as "Done" with Reopen until the page is left -- not in the cache, which the
 * next push replaces. A failed write puts the row back and says why. Every
 * row's text opens TODO.md in the dashboard file viewer.
 */
export function TodosPanel({ snap, failed, rows, now }: {
  snap: HomeSnapshot | undefined;
  failed: boolean;
  rows: number;
  now: Date;
}) {
  const todos = snap?.todos;
  return (
    <HomeSection
      title="My todos"
      aside={todos && <><span className="font-mono tabular-nums">{todos.openCount}</span> open</>}
    >
      <PanelBody snap={snap} failed={failed} rows={Math.min(rows, 3)}>
        {(s) => <Todos todos={s.todos} rows={rows} now={now} />}
      </PanelBody>
    </HomeSection>
  );
}

const without = (o: Record<string, string>, k: string) => Object.fromEntries(Object.entries(o).filter(([key]) => key !== k));
const tag = (t: HomeTodo) =>
  [t.route ? `#${t.route.replace(/^#/, '')}` : null, t.date ? shortDate(t.date) : null].filter(Boolean) as string[];

function Todos({ todos, rows, now }: { todos: HomeTodos; rows: number; now: Date }) {
  const cmd = useHomeTodoCommands();
  /** Lines ticked in this view, as they were before the tick. */
  const [ticked, setTicked] = useState<HomeTodo[]>([]);
  /** Text being saved, by the line's raw identity: the row shows it at once. */
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [adds, setAdds] = useState<string[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Lines with a write in flight. The tick is optimistic, so Reopen appears at
  // once; a Reopen sent before the tick reached TODO.md was refused and the tick
  // then landed (found live, 2026-10-28). No second write until the first settles.
  const [writing, setWriting] = useState<ReadonlySet<string>>(new Set());
  const track = async (raw: string, work: () => Promise<void>) => {
    setWriting((w) => new Set(w).add(raw));
    try { await work(); } finally { setWriting((w) => { const n = new Set(w); n.delete(raw); return n; }); }
  };

  const tickedRaw = new Set(ticked.map((t) => t.raw));
  const open = todos.items.filter((t) => !tickedRaw.has(t.raw));
  const { shown, more } = sliceRows(open, rows);
  const href = todoHref(todos.file);

  const fail = (key: string, verb: string, err: unknown) =>
    setErrors((e) => ({ ...e, [key]: `Couldn't ${verb}: ${serverErrorMessage(err)}` }));

  const tick = (t: HomeTodo) => track(t.raw, async () => {
    setErrors((e) => without(e, t.raw));
    setTicked((xs) => [t, ...xs]);
    try {
      await cmd.patch({ raw: t.raw, action: 'done' });
    } catch (err) {
      setTicked((xs) => xs.filter((x) => x.raw !== t.raw));
      fail(t.raw, 'tick it', err);
    }
  });

  const reopen = (t: HomeTodo) => track(t.raw, async () => {
    setErrors((e) => without(e, `done:${t.raw}`));
    try {
      await cmd.patch({ raw: doneTodoRaw(t.raw), action: 'reopen' });
      setTicked((xs) => xs.filter((x) => x.raw !== t.raw));
    } catch (err) {
      fail(`done:${t.raw}`, 'reopen it', err);
    }
  });

  const edit = async (t: HomeTodo, text: string) => {
    setEditing(null);
    if (text === t.text) return;
    setErrors((e) => without(e, t.raw));
    setEdits((x) => ({ ...x, [t.raw]: text }));
    try {
      await cmd.patch({ raw: t.raw, action: 'edit', text });
    } catch (err) {
      fail(t.raw, 'save it', err);
    } finally {
      setEdits((x) => without(x, t.raw));
    }
  };

  const add = async (text: string): Promise<string | null> => {
    setAdds((xs) => [text, ...xs]);
    try {
      await cmd.add(text);
      return null;
    } catch (err) {
      return serverErrorMessage(err);
    } finally {
      setAdds((xs) => xs.filter((x) => x !== text));
    }
  };

  const nothing = shown.length === 0 && ticked.length === 0 && adds.length === 0;

  return (
    <>
      <SourceNote name="Todos" meta={todos} now={now} />
      {nothing
        ? <EmptyRow>No open todos.</EmptyRow>
        : (
          <div className={HOME_LIST}>
            {adds.map((text) => (
              <div key={`add:${text}`} className={HOME_ROW}>
                <span className="grid place-items-center shrink-0 w-6 h-6 coarse:w-11 coarse:h-11 text-fg-muted"><Icon icon={Square} size="sm" /></span>
                <span className="flex-1 min-w-0 flex flex-col gap-0.5">
                  <span className="truncate text-body text-fg">{text}</span>
                  <span className="text-cap text-fg-muted">Adding</span>
                </span>
              </div>
            ))}
            {ticked.map((t) => (
              <div key={`done:${t.raw}`}>
                <div className={HOME_ROW_HOLDER}>
                  <span className="grid place-items-center shrink-0 w-6 h-6 coarse:w-11 coarse:h-11"><Icon icon={SquareCheck} size="sm" className="text-ok" /></span>
                  <Link to={href} className="flex-1 min-w-0 flex flex-col gap-0.5 coarse:self-center">
                    <span className="truncate text-body text-fg-muted line-through">{t.text}</span>
                    <span className="text-cap text-ok">Done</span>
                  </Link>
                  <Button size="sm" variant="ghost" onClick={() => reopen(t)} disabled={writing.has(t.raw)}>Reopen</Button>
                </div>
                {errors[`done:${t.raw}`] && <RowError>{errors[`done:${t.raw}`]}</RowError>}
              </div>
            ))}
            {shown.map((t) => (
              <div key={t.raw}>
                {editing === t.raw
                  ? <TodoEditor todo={t} onSave={(text) => edit(t, text)} onCancel={() => setEditing(null)} />
                  : (
                    <div className={`group ${HOME_ROW_HOLDER}`}>
                      <button
                        type="button"
                        onClick={() => tick(t)}
                        disabled={writing.has(t.raw)}
                        aria-label={`Tick ${t.text}`}
                        title="Mark done"
                        className={`${TOUCH_HIT} grid place-items-center shrink-0 w-6 h-6 rounded-md text-fg-muted hover:text-fg disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-accent`}
                      >
                        <Icon icon={Square} size="sm" />
                      </button>
                      <Link to={href} className="flex-1 min-w-0 flex flex-col justify-center gap-0.5 coarse:self-center coarse:min-h-11 hover:underline underline-offset-2">
                        <span className="truncate text-body text-fg" title={edits[t.raw] ?? t.text}>{edits[t.raw] ?? t.text}</span>
                        {tag(t).length > 0 && <span className="truncate font-mono tabular-nums text-cap text-fg-muted">{tag(t).join(MIDDOT)}</span>}
                      </Link>
                      <IconButton icon={Pencil} label={`Edit ${t.text}`} size="sm" onClick={() => setEditing(t.raw)} className={HOVER_REVEAL} />
                    </div>
                  )}
                {errors[t.raw] && <RowError>{errors[t.raw]}</RowError>}
              </div>
            ))}
          </div>
        )}
      <AddTodo add={add} />
      <MoreLine>
        {more > 0 && <><span className="font-mono tabular-nums">{more}</span> more &middot; </>}
        <Link to={href} className={ASIDE_LINK}>All todos</Link>
      </MoreLine>
    </>
  );
}

function TodoEditor({ todo, onSave, onCancel }: { todo: HomeTodo; onSave: (text: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(todo.text);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) onSave(text.trim());
  };
  return (
    <form onSubmit={submit} className={`${HOME_ROW} flex-wrap`} aria-label={`Edit ${todo.text}`}>
      <Input aria-label="Todo" value={text} onChange={(e) => setText(e.target.value)} required autoFocus className="flex-1 min-w-40" />
      <Button type="submit" size="sm" variant="secondary">Save</Button>
      <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
    </form>
  );
}

function AddTodo({ add }: { add: (text: string) => Promise<string | null> }) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (!value) return;
    setError(null);
    setText('');
    const err = await add(value);
    if (err) {
      setText(value);
      setError(err);
    }
  };
  return (
    <form onSubmit={submit} aria-label="Add a todo" className="mt-2 px-1 lg:px-2.5">
      <div className="flex gap-2">
        <Input aria-label="New todo" placeholder="Add a todo" value={text} onChange={(e) => setText(e.target.value)} className="flex-1 min-w-0" />
        <Button type="submit" size="md" variant="secondary" icon={Plus} disabled={!text.trim()}>Add</Button>
      </div>
      {error && <p role="alert" className="mt-1 text-cap text-err">Couldn&apos;t add it: {error}</p>}
    </form>
  );
}
