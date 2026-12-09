import { ChevronUp, ChevronDown, Pencil, Trash2 } from 'lucide-react';
import { Sel } from './Sel';
import { IconButton } from '../../ui/IconButton';
import { OverflowMenu } from '../../ui/OverflowMenu';
import { HOVER_REVEAL } from '../../ui/touch';
import { Quiz, Flashcard } from './interactiveBlocks';
import LessonSandboxBlock from './LessonSandboxBlock';
import LessonDrawingBlock from './LessonDrawingBlock';
import { proseP, h2Style, frame, box, serif } from './styles';
import type { Block, RuntimeRequest, RuntimeResponse } from '../../../lib/types/lesson';

// Opt-in authoring controls: when passed, each block gets a hover toolbar
// (move up/down, edit, delete). Omitted in Present mode so the reader stays clean.
export interface LessonAuthoring {
  onEdit: (block: Block) => void;
  onDelete: (block: Block) => void;
  onMove: (block: Block, dir: -1 | 1) => void;
}

// Bound to (this workspace, this lesson): forwards a sandboxed block's runtime
// call to the server. Omitted where there is no live runtime.
export type LessonRuntimeCall = (blockId: string, req: RuntimeRequest) => Promise<RuntimeResponse>;

// Data-driven renderer for a lesson's block list: each block becomes a
// selectable [data-kind] element via <Sel>, reusing the Lesson View port's
// styling. Interactive widget/embed blocks render sandboxed via
// LessonSandboxBlock (iframe + trust-gated runtime bridge).

const listStyle = {
  fontFamily: serif, fontSize: 18, lineHeight: 1.7, color: 'var(--lv-body)',
  margin: 0, paddingLeft: 26, display: 'flex', flexDirection: 'column' as const, gap: 9, borderRadius: 8,
};

const LABEL: Record<Block['kind'], string> = {
  paragraph: 'Paragraph', heading: 'Section heading', callout: 'Callout', list: 'List',
  keyterms: 'Key terms', image: 'Image', video: 'Video', widget: 'Interactive widget',
  quiz: 'Quiz', flashcard: 'Flashcard', embed: 'Embedded resource', drawing: 'Drawing',
};

function Placeholder({ label }: { label: string }) {
  return (
    <div style={{ aspectRatio: '16/6', background: 'repeating-linear-gradient(135deg,var(--bg-tertiary),var(--bg-tertiary) 11px,var(--bg-secondary) 11px,var(--bg-secondary) 22px)', display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 'var(--lv-radius)' }}>
      <span style={{ fontFamily: 'var(--lv-mono)', fontSize: 12, color: 'var(--text-muted)', letterSpacing: '.03em' }}>[ {label} ]</span>
    </div>
  );
}

// Render one block's inner content + the Sel wrapper. `sectionTitle` is the
// enclosing heading (for block-scope labels), undefined on the heading itself.
function BlockView({ block, sectionTitle, runtimeCall, workspaceId }: { block: Block; sectionTitle?: string; runtimeCall?: LessonRuntimeCall; workspaceId?: string }) {
  const common = { id: block.id, kind: block.kind, label: LABEL[block.kind], blockTitle: sectionTitle };
  switch (block.kind) {
    case 'paragraph':
      return <Sel {...common} as="p" style={proseP}>{block.text}</Sel>;
    case 'heading':
      return <Sel {...common} as={block.level === 3 ? 'h3' : 'h2'} style={h2Style}>{block.text}</Sel>;
    case 'callout':
      return (
        <Sel {...common} as="div" style={{ borderLeft: '2px solid var(--accent-primary)', padding: '4px 0 4px 18px', borderRadius: '0 8px 8px 0' }}>
          {block.label && <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '.1em', textTransform: 'uppercase', color: 'var(--accent-primary)', marginBottom: 6 }}>{block.label}</div>}
          <p style={{ fontFamily: serif, fontSize: 17, lineHeight: 1.65, color: 'var(--lv-body)', margin: 0 }}>{block.text}</p>
        </Sel>
      );
    case 'list':
      return (
        <Sel {...common} as={block.ordered ? 'ol' : 'ul'} style={listStyle}>
          {block.items.map((it, i) => <li key={i}>{it}</li>)}
        </Sel>
      );
    case 'keyterms':
      return (
        <Sel {...common} as="div" style={box}>
          <dl style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
            {block.terms.map((t, i) => (
              <div key={i} style={{ display: 'grid', gridTemplateColumns: '150px 1fr', gap: 14, paddingBottom: i < block.terms.length - 1 ? 12 : 0, borderBottom: i < block.terms.length - 1 ? '1px solid var(--border-default)' : 'none' }}>
                <dt style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>{t.term}</dt>
                <dd style={{ margin: 0, fontSize: 14, lineHeight: 1.55, color: 'var(--text-secondary)' }}>{t.def}</dd>
              </div>
            ))}
          </dl>
        </Sel>
      );
    case 'image':
      return (
        <Sel {...common} as="figure" style={frame}>
          {block.src
            ? <img src={block.src} alt={block.alt || ''} style={{ width: '100%', display: 'block' }} />
            : <Placeholder label={block.alt || 'image'} />}
          {block.caption && <figcaption style={{ padding: '9px 14px', fontSize: 12, color: 'var(--text-muted)', background: 'var(--bg-secondary)', borderTop: '1px solid var(--border-default)' }}>{block.caption}</figcaption>}
        </Sel>
      );
    case 'video':
      return (
        <Sel {...common} as="div" style={frame}>
          {block.src
            ? <video src={block.src} controls style={{ width: '100%', display: 'block' }} />
            : <Placeholder label={block.title || 'video'} />}
          {(block.title || block.duration) && <div style={{ padding: '11px 14px', background: 'var(--bg-secondary)', borderTop: '1px solid var(--border-default)', fontSize: 13, color: 'var(--text-secondary)' }}>{block.title}{block.duration ? ` (${block.duration})` : ''}</div>}
        </Sel>
      );
    case 'quiz':
      return <Sel {...common} as="div" style={box}><Quiz question={block.question} options={block.options} multi={block.multi} /></Sel>;
    case 'flashcard':
      return (
        <Sel {...common} as="div" style={{ border: '1px solid var(--border-default)', borderRadius: 'var(--lv-radius)', background: 'linear-gradient(180deg,var(--bg-tertiary),var(--bg-secondary))', padding: '24px 20px' }}>
          <Flashcard front={block.front} back={block.back} />
        </Sel>
      );
    case 'widget':
    case 'embed':
      return (
        <Sel {...common} as="div" style={{ borderRadius: 'var(--lv-radius)' }}>
          <LessonSandboxBlock block={block} runtimeCall={runtimeCall} />
        </Sel>
      );
    case 'drawing':
      return (
        <Sel {...common} as="div" style={{ borderRadius: 'var(--lv-radius)' }}>
          {block.title && <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6, fontFamily: 'var(--lv-mono)' }}>{block.title}</div>}
          <LessonDrawingBlock block={block} workspaceId={workspaceId} />
        </Sel>
      );
    default:
      return null;
  }
}

// Attach each block's enclosing section title (the last heading). Pure, kept
// out of the render body so the running `section` is not a render-scope reassign.
function withSections(blocks: Block[]): { block: Block; sectionTitle?: string }[] {
  let section: string | undefined;
  return blocks.map((block) => {
    if (block.kind === 'heading') { section = block.text; return { block, sectionTitle: undefined }; }
    return { block, sectionTitle: section };
  });
}

// Authoring actions for one block. With a mouse: a hover toolbar (revealed on
// row hover or keyboard focus). On a finger there is no hover, so the SAME four
// actions open from a "..." menu instead (Rule H4). Both stop propagation so a
// press never bubbles to the block's selection handler -- the menu is portalled,
// and React bubbles portal events to the block.
function BlockToolbar({ block, index, total, authoring }: {
  block: Block; index: number; total: number; authoring: LessonAuthoring;
}) {
  const actions = [
    { label: 'Move up', icon: ChevronUp, disabled: index === 0, onSelect: () => authoring.onMove(block, -1) },
    { label: 'Move down', icon: ChevronDown, disabled: index === total - 1, onSelect: () => authoring.onMove(block, 1) },
    { label: 'Edit block', icon: Pencil, onSelect: () => authoring.onEdit(block) },
    { label: 'Delete block', icon: Trash2, danger: true, onSelect: () => authoring.onDelete(block) },
  ];
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <>
      <div className={`lv-block-tools absolute -top-3 right-0 z-sticky hidden fine:flex items-center gap-0.5 rounded-md border border-line bg-surface px-1 py-0.5 shadow-sm ${HOVER_REVEAL} transition-opacity`}>
        {actions.map((a) => (
          <IconButton
            key={a.label}
            icon={a.icon}
            label={a.label}
            size="sm"
            disabled={a.disabled}
            onClick={(e) => { e.stopPropagation(); if (!a.disabled) a.onSelect(); }}
          />
        ))}
      </div>
      <div className="absolute -top-2 right-0 z-sticky fine:hidden" onClick={stop} onKeyDown={stop}>
        <OverflowMenu label={`block ${index + 1} (${block.kind})`} actions={actions} />
      </div>
    </>
  );
}

/** The full reading-order article, driven by a lesson's block list. */
export function LessonBlocks({ blocks, authoring, runtimeCall, workspaceId }: {
  blocks: Block[]; authoring?: LessonAuthoring; runtimeCall?: LessonRuntimeCall; workspaceId?: string;
}) {
  const sectioned = withSections(blocks);
  if (!authoring) {
    return <>{sectioned.map(({ block, sectionTitle }) => <BlockView key={block.id} block={block} sectionTitle={sectionTitle} runtimeCall={runtimeCall} workspaceId={workspaceId} />)}</>;
  }
  return (
    <>
      {sectioned.map(({ block, sectionTitle }, i) => (
        <div key={block.id} className="group relative">
          <BlockView block={block} sectionTitle={sectionTitle} runtimeCall={runtimeCall} workspaceId={workspaceId} />
          <BlockToolbar block={block} index={i} total={blocks.length} authoring={authoring} />
        </div>
      ))}
    </>
  );
}
