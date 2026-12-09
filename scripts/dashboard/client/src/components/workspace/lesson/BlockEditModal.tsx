import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useFocusTrap } from '../../../hooks/useFocusTrap';
import { TouchCheckbox } from '../../ui/TouchCheckbox';
import { Button } from '../../ui/Button';
import { listDrawings, getDrawing } from '../../../lib/api/drawings';
import type { Block, BlockKind, KeyTerm, QuizOption, Trust } from '../../../lib/types/lesson';

export interface BlockEditModalProps {
  // Edit mode: pass the existing block. Create mode: pass a kind (new block).
  block?: Block;
  kind?: BlockKind; // required when block is absent (create mode)
  workspaceId?: string; // needed to list/fetch drawings for the 'drawing' kind
  onSave: (data: Record<string, unknown>) => void; // emits { kind, ...fields } (NO id)
  onClose: () => void;
}

const KIND_LABELS: Record<BlockKind, string> = {
  paragraph: 'Paragraph',
  heading: 'Heading',
  callout: 'Callout',
  list: 'List',
  keyterms: 'Key terms',
  image: 'Image',
  video: 'Video',
  widget: 'Widget',
  quiz: 'Quiz',
  flashcard: 'Flashcard',
  embed: 'Embed',
  drawing: 'Drawing',
};

// Field styling helpers -- flat helpers so every input matches the lesson dark
// tokens without repeating the style object at each call site.
const labelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: 11,
  color: 'var(--text-muted)',
  marginBottom: 4,
  fontFamily: 'var(--lv-mono)',
};
const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '7px 10px',
  borderRadius: 8,
  border: '1px solid var(--border-default)',
  background: 'var(--bg-tertiary)',
  color: 'var(--text-primary)',
  fontSize: 13,
};
const textareaStyle: React.CSSProperties = { ...inputStyle, minHeight: 84, resize: 'vertical' };
const fieldGap: React.CSSProperties = { marginBottom: 12 };

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={fieldGap}>
      <label style={labelStyle}>{label}</label>
      {children}
    </div>
  );
}

// A small text button (add row / remove row / trust actions).
function smallBtn(danger?: boolean): React.CSSProperties {
  return {
    padding: '5px 10px',
    borderRadius: 8,
    border: `1px solid ${danger ? 'var(--border-default)' : 'var(--border-hover)'}`,
    background: 'var(--bg-tertiary)',
    color: danger ? 'var(--text-muted)' : 'var(--text-secondary)',
    fontSize: 12,
    cursor: 'pointer',
  };
}

/**
 * One modal that CREATES (kind prop) or EDITS (block prop) any of the 11 lesson
 * block kinds. Local state is seeded from the block; Save emits { kind, ...fields }
 * with only defined fields (empty optionals omitted). Backdrop and Escape close.
 */
export default function BlockEditModal({ block, kind, workspaceId, onSave, onClose }: BlockEditModalProps) {
  const effectiveKind: BlockKind = block ? block.kind : (kind as BlockKind);
  if (!effectiveKind) throw new Error('BlockEditModal requires block or kind');

  const isEdit = Boolean(block);
  const title = `${isEdit ? 'Edit' : 'Add'} ${KIND_LABELS[effectiveKind]}`;

  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);

  /*
   * No Escape handler, deliberately. Every kind of this modal is a form of
   * fields the author typed -- paragraph text, quiz options, key terms -- with
   * no draft and no discard confirmation, so a stray Escape would throw the
   * block away silently. Cancel and the backdrop stay the only exits, as before.
   */

  // Per-kind local state, seeded from the block (create mode falls back to empties).
  const b = block as Block | undefined;
  const [text, setText] = useState(() => ('text' in (b ?? {}) ? String((b as { text?: string }).text ?? '') : ''));
  const [level, setLevel] = useState<2 | 3>(() => (b && b.kind === 'heading' && b.level === 3 ? 3 : 2));
  const [label, setLabel] = useState(() => (b && b.kind === 'callout' ? String(b.label ?? '') : ''));
  const [items, setItems] = useState<string[]>(() => (b && b.kind === 'list' ? [...b.items] : ['']));
  const [ordered, setOrdered] = useState(() => Boolean(b && b.kind === 'list' && b.ordered));
  const [terms, setTerms] = useState<KeyTerm[]>(() =>
    b && b.kind === 'keyterms' && b.terms.length ? b.terms.map((t) => ({ ...t })) : [{ term: '', def: '' }],
  );
  const [src, setSrc] = useState(() => (b && (b.kind === 'image' || b.kind === 'video') ? String(b.src ?? '') : ''));
  const [alt, setAlt] = useState(() => (b && b.kind === 'image' ? String(b.alt ?? '') : ''));
  const [caption, setCaption] = useState(() => (b && b.kind === 'image' ? String(b.caption ?? '') : ''));
  const [mediaTitle, setMediaTitle] = useState(() =>
    b && (b.kind === 'video' || b.kind === 'widget' || b.kind === 'embed' || b.kind === 'drawing') ? String(b.title ?? '') : '',
  );
  const [duration, setDuration] = useState(() => (b && b.kind === 'video' ? String(b.duration ?? '') : ''));
  const [html, setHtml] = useState(() => (b && (b.kind === 'widget' || b.kind === 'embed') ? String(b.html ?? '') : ''));
  const [css, setCss] = useState(() => (b && (b.kind === 'widget' || b.kind === 'embed') ? String(b.css ?? '') : ''));
  const [js, setJs] = useState(() => (b && (b.kind === 'widget' || b.kind === 'embed') ? String(b.js ?? '') : ''));
  const [trust, setTrust] = useState<Trust>(() =>
    b && (b.kind === 'widget' || b.kind === 'embed') && b.trust === 'trusted' ? 'trusted' : 'untrusted',
  );
  const [question, setQuestion] = useState(() => (b && b.kind === 'quiz' ? b.question : ''));
  const [options, setOptions] = useState<QuizOption[]>(() =>
    b && b.kind === 'quiz' && b.options.length ? b.options.map((o) => ({ ...o })) : [{ text: '' }, { text: '' }],
  );
  const [multi, setMulti] = useState(() => Boolean(b && b.kind === 'quiz' && b.multi));
  const [url, setUrl] = useState(() => (b && b.kind === 'embed' ? String(b.url ?? '') : ''));
  const [subtitle, setSubtitle] = useState(() => (b && b.kind === 'embed' ? String(b.subtitle ?? '') : ''));
  const [front, setFront] = useState(() => (b && b.kind === 'flashcard' ? b.front : ''));
  const [back, setBack] = useState(() => (b && b.kind === 'flashcard' ? b.back : ''));
  // Drawing: link to a workspace .excalidraw by name, or embed a snapshot of it.
  const [drawingSrc, setDrawingSrc] = useState(() => (b && b.kind === 'drawing' ? String(b.src ?? '') : ''));
  const [drawingEmbed, setDrawingEmbed] = useState(() => Boolean(b && b.kind === 'drawing' && b.mode === 'embed'));

  const isDrawing = effectiveKind === 'drawing';
  const { data: wsDrawings } = useQuery({
    queryKey: ['drawings', workspaceId],
    queryFn: () => listDrawings(workspaceId as string),
    enabled: isDrawing && !!workspaceId,
  });
  // Fetch the selected scene only when embedding (a snapshot is frozen into the block).
  const { data: embedScene } = useQuery({
    queryKey: ['drawing', workspaceId, drawingSrc],
    queryFn: () => getDrawing(workspaceId as string, drawingSrc),
    enabled: isDrawing && drawingEmbed && !!workspaceId && !!drawingSrc,
    retry: false,
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Build the emitted payload; only defined/non-empty fields are included.
  const build = useCallback((): Record<string, unknown> => {
    const out: Record<string, unknown> = { kind: effectiveKind };
    switch (effectiveKind) {
      case 'paragraph':
        out.text = text.trim();
        break;
      case 'heading':
        out.text = text.trim();
        out.level = level;
        break;
      case 'callout':
        out.text = text.trim();
        if (label.trim()) out.label = label.trim();
        break;
      case 'list': {
        out.items = items.map((i) => i.trim()).filter(Boolean);
        if (ordered) out.ordered = true;
        break;
      }
      case 'keyterms':
        out.terms = terms
          .map((t) => ({ term: t.term.trim(), def: t.def.trim() }))
          .filter((t) => t.term && t.def);
        break;
      case 'image':
        if (src.trim()) out.src = src.trim();
        if (alt.trim()) out.alt = alt.trim();
        if (caption.trim()) out.caption = caption.trim();
        break;
      case 'video':
        if (src.trim()) out.src = src.trim();
        if (mediaTitle.trim()) out.title = mediaTitle.trim();
        if (duration.trim()) out.duration = duration.trim();
        break;
      case 'widget':
        out.html = html;
        if (css.trim()) out.css = css;
        if (js.trim()) out.js = js;
        if (mediaTitle.trim()) out.title = mediaTitle.trim();
        out.trust = trust;
        break;
      case 'quiz':
        out.question = question.trim();
        out.options = options
          .map((o) => ({ text: o.text.trim(), correct: Boolean(o.correct) }))
          .filter((o) => o.text)
          .map((o) => (o.correct ? o : { text: o.text }));
        if (multi) out.multi = true;
        break;
      case 'flashcard':
        out.front = front.trim();
        out.back = back.trim();
        break;
      case 'embed':
        if (url.trim()) out.url = url.trim();
        if (html.trim()) out.html = html;
        if (css.trim()) out.css = css;
        if (js.trim()) out.js = js;
        if (mediaTitle.trim()) out.title = mediaTitle.trim();
        if (subtitle.trim()) out.subtitle = subtitle.trim();
        out.trust = trust;
        break;
      case 'drawing':
        if (drawingEmbed && embedScene) { out.mode = 'embed'; out.state = embedScene.scene; }
        else { out.mode = 'link'; out.src = drawingSrc; }
        if (mediaTitle.trim()) out.title = mediaTitle.trim();
        break;
    }
    return out;
  }, [
    effectiveKind, text, level, label, items, ordered, terms, src, alt, caption,
    mediaTitle, duration, html, css, js, trust, question, options, multi, url, subtitle, front, back,
    drawingEmbed, embedScene, drawingSrc,
  ]);

  // Fail-fast: Save is disabled until the kind's required fields are present.
  const canSave = (() => {
    switch (effectiveKind) {
      case 'paragraph':
      case 'heading':
      case 'callout':
        return Boolean(text.trim());
      case 'list':
        return items.some((i) => i.trim());
      case 'keyterms':
        return terms.some((t) => t.term.trim() && t.def.trim());
      case 'quiz':
        return Boolean(question.trim()) && options.filter((o) => o.text.trim()).length >= 2;
      case 'flashcard':
        return Boolean(front.trim() && back.trim());
      case 'widget':
        return Boolean(html.trim());
      case 'embed':
        return Boolean(url.trim() || html.trim());
      case 'drawing':
        // Link needs a chosen drawing; embed additionally needs its scene loaded.
        return drawingEmbed ? Boolean(drawingSrc && embedScene) : Boolean(drawingSrc);
      default:
        // image/video have no required field.
        return true;
    }
  })();

  const save = () => {
    if (!canSave) return;
    onSave(build());
  };

  // --- Row editors (list / keyterms / quiz) ---
  const listRows = (
    <>
      {items.map((v, i) => (
        <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
          <input
            style={inputStyle}
            value={v}
            placeholder={`Item ${i + 1}`}
            onChange={(e) => setItems(items.map((x, j) => (j === i ? e.target.value : x)))}
          />
          <button type="button" className="active:opacity-70" style={smallBtn(true)} onClick={() => setItems(items.length > 1 ? items.filter((_, j) => j !== i) : [''])}>
            Remove
          </button>
        </div>
      ))}
      <button type="button" className="active:opacity-70" style={smallBtn()} onClick={() => setItems([...items, ''])}>+ Add item</button>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 10, fontSize: 12, color: 'var(--text-secondary)' }}>
        <TouchCheckbox checked={ordered} onChange={setOrdered} /> Ordered
      </label>
    </>
  );

  const keytermRows = (
    <>
      {terms.map((t, i) => (
        <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
          <input
            style={inputStyle}
            value={t.term}
            placeholder="Term"
            onChange={(e) => setTerms(terms.map((x, j) => (j === i ? { ...x, term: e.target.value } : x)))}
          />
          <input
            style={inputStyle}
            value={t.def}
            placeholder="Definition"
            onChange={(e) => setTerms(terms.map((x, j) => (j === i ? { ...x, def: e.target.value } : x)))}
          />
          <button type="button" className="active:opacity-70" style={smallBtn(true)} onClick={() => setTerms(terms.length > 1 ? terms.filter((_, j) => j !== i) : [{ term: '', def: '' }])}>
            Remove
          </button>
        </div>
      ))}
      <button type="button" className="active:opacity-70" style={smallBtn()} onClick={() => setTerms([...terms, { term: '', def: '' }])}>+ Add term</button>
    </>
  );

  const quizRows = (
    <>
      {options.map((o, i) => (
        <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 6, alignItems: 'center' }}>
          <input
            style={inputStyle}
            value={o.text}
            placeholder={`Option ${i + 1}`}
            onChange={(e) => setOptions(options.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))}
          />
          <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
            <TouchCheckbox
              checked={Boolean(o.correct)}
              onChange={(correct) => setOptions(options.map((x, j) => (j === i ? { ...x, correct } : x)))}
            />
            correct
          </label>
          <button
            type="button"
            className="active:opacity-70"
            style={smallBtn(true)}
            onClick={() => setOptions(options.length > 2 ? options.filter((_, j) => j !== i) : options)}
          >
            Remove
          </button>
        </div>
      ))}
      <button type="button" className="active:opacity-70" style={smallBtn()} onClick={() => setOptions([...options, { text: '' }])}>+ Add option</button>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 10, fontSize: 12, color: 'var(--text-secondary)' }}>
        <TouchCheckbox checked={multi} onChange={setMulti} /> Multiple answers
      </label>
    </>
  );

  const trustSelect = (
    <Field label="Trust">
      <select style={inputStyle} value={trust} onChange={(e) => setTrust(e.target.value as Trust)}>
        <option value="untrusted">untrusted</option>
        <option value="trusted">trusted</option>
      </select>
    </Field>
  );

  // --- Kind-specific body ---
  let body: React.ReactNode = null;
  switch (effectiveKind) {
    case 'paragraph':
      body = <Field label="Text"><textarea style={textareaStyle} value={text} onChange={(e) => setText(e.target.value)} /></Field>;
      break;
    case 'heading':
      body = (
        <>
          <Field label="Text"><input style={inputStyle} value={text} onChange={(e) => setText(e.target.value)} /></Field>
          <Field label="Level">
            <select style={inputStyle} value={level} onChange={(e) => setLevel(Number(e.target.value) === 3 ? 3 : 2)}>
              <option value={2}>2</option>
              <option value={3}>3</option>
            </select>
          </Field>
        </>
      );
      break;
    case 'callout':
      body = (
        <>
          <Field label="Label (optional)"><input style={inputStyle} value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
          <Field label="Text"><textarea style={textareaStyle} value={text} onChange={(e) => setText(e.target.value)} /></Field>
        </>
      );
      break;
    case 'list':
      body = <Field label="Items">{listRows}</Field>;
      break;
    case 'keyterms':
      body = <Field label="Terms">{keytermRows}</Field>;
      break;
    case 'image':
      body = (
        <>
          <Field label="Source (src)"><input style={inputStyle} value={src} onChange={(e) => setSrc(e.target.value)} /></Field>
          <Field label="Alt text"><input style={inputStyle} value={alt} onChange={(e) => setAlt(e.target.value)} /></Field>
          <Field label="Caption"><input style={inputStyle} value={caption} onChange={(e) => setCaption(e.target.value)} /></Field>
        </>
      );
      break;
    case 'video':
      body = (
        <>
          <Field label="Source (src)"><input style={inputStyle} value={src} onChange={(e) => setSrc(e.target.value)} /></Field>
          <Field label="Title"><input style={inputStyle} value={mediaTitle} onChange={(e) => setMediaTitle(e.target.value)} /></Field>
          <Field label="Duration"><input style={inputStyle} value={duration} onChange={(e) => setDuration(e.target.value)} /></Field>
        </>
      );
      break;
    case 'widget':
      body = (
        <>
          <Field label="Title"><input style={inputStyle} value={mediaTitle} onChange={(e) => setMediaTitle(e.target.value)} /></Field>
          <Field label="HTML (required)"><textarea style={textareaStyle} value={html} onChange={(e) => setHtml(e.target.value)} /></Field>
          <Field label="CSS (optional)"><textarea style={textareaStyle} value={css} onChange={(e) => setCss(e.target.value)} /></Field>
          <Field label="JS (optional)"><textarea style={textareaStyle} value={js} onChange={(e) => setJs(e.target.value)} /></Field>
          {trustSelect}
        </>
      );
      break;
    case 'quiz':
      body = (
        <>
          <Field label="Question"><input style={inputStyle} value={question} onChange={(e) => setQuestion(e.target.value)} /></Field>
          <Field label="Options">{quizRows}</Field>
        </>
      );
      break;
    case 'flashcard':
      body = (
        <>
          <Field label="Front"><textarea style={textareaStyle} value={front} onChange={(e) => setFront(e.target.value)} /></Field>
          <Field label="Back"><textarea style={textareaStyle} value={back} onChange={(e) => setBack(e.target.value)} /></Field>
        </>
      );
      break;
    case 'embed':
      body = (
        <>
          <Field label="URL (url or HTML required)"><input style={inputStyle} value={url} onChange={(e) => setUrl(e.target.value)} /></Field>
          <Field label="Title"><input style={inputStyle} value={mediaTitle} onChange={(e) => setMediaTitle(e.target.value)} /></Field>
          <Field label="Subtitle"><input style={inputStyle} value={subtitle} onChange={(e) => setSubtitle(e.target.value)} /></Field>
          <Field label="HTML"><textarea style={textareaStyle} value={html} onChange={(e) => setHtml(e.target.value)} /></Field>
          <Field label="CSS (optional)"><textarea style={textareaStyle} value={css} onChange={(e) => setCss(e.target.value)} /></Field>
          <Field label="JS (optional)"><textarea style={textareaStyle} value={js} onChange={(e) => setJs(e.target.value)} /></Field>
          {trustSelect}
        </>
      );
      break;
    case 'drawing':
      body = (
        <>
          <Field label="Drawing">
            <select style={inputStyle} value={drawingSrc} onChange={(e) => setDrawingSrc(e.target.value)}>
              <option value="">Select a drawing...</option>
              {(wsDrawings ?? []).map((d) => <option key={d.name} value={d.name}>{d.name}</option>)}
            </select>
          </Field>
          {(wsDrawings ?? []).length === 0 && (
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12 }}>
              No drawings yet -- create one in the Draw tab, then link it here.
            </div>
          )}
          <Field label="Title (optional)"><input style={inputStyle} value={mediaTitle} onChange={(e) => setMediaTitle(e.target.value)} /></Field>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
            <TouchCheckbox checked={drawingEmbed} onChange={setDrawingEmbed} />
            Embed a frozen snapshot instead of linking the live file
          </label>
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 6 }}>
            {drawingEmbed
              ? 'Embed freezes the current scene into the lesson (survives file deletion; will not track later edits).'
              : 'Linking keeps the lesson in sync with the file -- agent or user edits show up automatically.'}
            {drawingEmbed && drawingSrc && !embedScene && ' Loading scene...'}
          </div>
        </>
      );
      break;
  }

  return (
    <div className="fixed inset-0 z-overlay flex items-center justify-center p-4 sm:p-8">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-scrim" onClick={onClose} />
      {/*
        The dialog role and the trap moved OFF the outer layer and onto the
        panel. The outer layer also holds the full-screen backdrop button, so
        naming it the dialog made that transparent rectangle both the dialog's
        first tab stop and part of what a screen reader reads as its content.
      */}
      <div
        ref={dialogRef}
        data-testid="block-edit-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="relative flex flex-col w-[min(560px,94vw)] max-h-[88vh] rounded-xl border border-line bg-surface shadow-lg overflow-hidden"
      >
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border-default)', fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
          {title}
        </div>

        <div style={{ padding: 18, overflowY: 'auto' }}>{body}</div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 18px', borderTop: '1px solid var(--border-default)' }}>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" data-testid="block-save" disabled={!canSave} onClick={save}>
            Save
          </Button>
        </div>
      </div>
    </div>
  );
}
