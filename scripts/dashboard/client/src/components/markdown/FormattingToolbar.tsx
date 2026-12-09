import { useRef, type ReactNode } from 'react';
import { Bold, Heading, Highlighter, Italic, Link, List, ListChecks, MoreHorizontal } from 'lucide-react';
import { DropdownMenu } from '../DropdownMenu';
import { IconButton } from '../ui/IconButton';
import { MENU_ROW } from '../ui/OverflowMenu';
import { CALLOUT_TYPES, type CalloutType } from '../../lib/markdown-callouts';
import type { ActiveFormat, FormatCommand } from '../../lib/markdown-commands';

/**
 * The formatting row above the prose editor (spec D2/D3,
 * docs/plans/2026-10-28-prose-editor-formatting-spec.md). Presentational: the
 * caller owns the commands, the active set and what sits at the right end.
 *
 * What fits is decided by a CONTAINER query on the row's own width (Rule A3:
 * the docked chat panel and the sidebar make the viewport lie), so it needs no
 * script and no measuring: below 31rem, or 56rem on a finger where every
 * button is 44px, the row-only buttons hide. The More menu renders in a portal,
 * outside that container, so when it opens it asks the row which buttons are
 * hidden right now and takes them in, with `moreExtras`. The CSS stays the one
 * definition of "narrow".
 *
 * Focus rule: a toolbar click must not move focus off the editor, or
 * CodeMirror loses its selection before the command reads it. The root
 * cancels mousedown and pointerdown; React events bubble through portals, so
 * this covers the menu panels too.
 */

interface FormattingToolbarProps {
  /** Lights pressed buttons. */
  active: ReadonlySet<ActiveFormat>;
  onCommand: (cmd: FormatCommand) => void;
  /**
   * Rendered at the right end (Save, Prose / Source). Wrap anything that should
   * leave a narrow row in `<span data-row-only className={ROW_ONLY_CLASS}>`.
   */
  trailing?: ReactNode;
  /** Added to More, after a separator, only while the row is narrow ("Edit as source"). */
  moreExtras?: { label: string; onSelect: () => void }[];
}

/** Hides an element when the toolbar row is narrow. Pair it with `data-row-only`. */
export const ROW_ONLY_CLASS = '@max-[31rem]:hidden coarse:@max-[56rem]:hidden';

/** True when the row's container query has hidden its row-only buttons. */
function rowIsNarrow(row: HTMLElement | null): boolean {
  const probe = row?.querySelector('[data-row-only]');
  return !!probe && getComputedStyle(probe).display === 'none';
}

const BOLD: FormatCommand = { kind: 'inline', mark: 'bold' };
const ITALIC: FormatCommand = { kind: 'inline', mark: 'italic' };
const HIGHLIGHT: FormatCommand = { kind: 'inline', mark: 'highlight' };
const STRIKE: FormatCommand = { kind: 'inline', mark: 'strike' };
const BULLET: FormatCommand = { kind: 'line', line: 'bullet' };
const TASK: FormatCommand = { kind: 'line', line: 'task' };
const LINK: FormatCommand = { kind: 'link' };

const HEADINGS: { label: string; level: 0 | 1 | 2 | 3; cls: string }[] = [
  { label: 'Heading 1', level: 1, cls: 'font-bold' },
  { label: 'Heading 2', level: 2, cls: 'font-semibold' },
  { label: 'Heading 3', level: 3, cls: 'font-semibold' },
  { label: 'Normal text', level: 0, cls: '' },
];

const CALLOUT_LABEL: Record<CalloutType, string> = {
  NOTE: 'Note', TIP: 'Tip', IMPORTANT: 'Important', WARNING: 'Warning', CAUTION: 'Caution',
};
// D6: type to colour, by the status tokens.
const CALLOUT_DOT: Record<CalloutType, string> = {
  NOTE: 'bg-info', TIP: 'bg-ok', IMPORTANT: 'bg-accent', WARNING: 'bg-warn', CAUTION: 'bg-err',
};

const ROW = `${MENU_ROW} text-fg`;

function Separator() {
  return <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-line" />;
}

function MenuRule() {
  return <div role="separator" className="my-1 h-px bg-line" />;
}

function Item({ label, shortcut, onSelect, close, children }: {
  label: string;
  shortcut?: string;
  onSelect: () => void;
  close: () => void;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={shortcut ? `${label} (${shortcut})` : undefined}
      onClick={() => { close(); onSelect(); }}
      className={ROW}
    >
      {children ?? <span className="truncate">{label}</span>}
      {shortcut && <kbd className="ml-auto font-mono text-micro text-fg-muted">{shortcut}</kbd>}
    </button>
  );
}

export function FormattingToolbar({ active, onCommand, trailing, moreExtras }: FormattingToolbarProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const headingActive = active.has('h1') || active.has('h2') || active.has('h3');
  const run = (cmd: FormatCommand) => () => onCommand(cmd);

  const button = (label: string, icon: typeof Bold, cmd: FormatCommand, pressed: boolean) => (
    <IconButton icon={icon} label={label} pressed={pressed} onClick={run(cmd)} />
  );
  // A wrapper, not a class on the primitive: IconButton's own display would fight it.
  const rowOnly = (child: ReactNode) => (
    <span data-row-only className={`flex shrink-0 items-center ${ROW_ONLY_CLASS}`}>{child}</span>
  );

  return (
    <div
      ref={rowRef}
      role="toolbar"
      aria-label="Formatting"
      onMouseDown={e => e.preventDefault()}
      onPointerDown={e => e.preventDefault()}
      className="@container flex flex-nowrap items-center gap-0.5 min-w-0"
    >
      {button('Bold (Ctrl+B)', Bold, BOLD, active.has('bold'))}
      {button('Italic (Ctrl+I)', Italic, ITALIC, active.has('italic'))}
      <DropdownMenu
        title="Heading"
        panelClassName="w-48"
        trigger={<IconButton icon={Heading} label="Heading" pressed={headingActive} />}
      >
        {close => HEADINGS.map(h => (
          <Item key={h.label} label={h.label} close={close} onSelect={run({ kind: 'heading', level: h.level })}>
            <span className={`truncate ${h.cls}`}>{h.label}</span>
          </Item>
        ))}
      </DropdownMenu>
      {rowOnly(<><Separator />{button('Bulleted list', List, BULLET, active.has('bullet'))}</>)}
      {button('Task', ListChecks, TASK, active.has('task'))}
      {rowOnly(button('Link', Link, LINK, false))}
      {button('Highlight (Ctrl+Shift+H)', Highlighter, HIGHLIGHT, active.has('highlight'))}
      <DropdownMenu
        title="More formatting"
        panelClassName="w-60"
        trigger={<IconButton icon={MoreHorizontal} label="More formatting" />}
      >
        {close => {
          const narrow = rowIsNarrow(rowRef.current);
          return (
            <>
              {narrow && <Item label="Bulleted list" close={close} onSelect={run(BULLET)} />}
              {narrow && <Item label="Link" close={close} onSelect={run(LINK)} />}
              <Item label="Strikethrough" shortcut="Ctrl+Shift+X" close={close} onSelect={run(STRIKE)} />
              <Item label="Numbered list" close={close} onSelect={run({ kind: 'line', line: 'number' })} />
              <Item label="Quote" close={close} onSelect={run({ kind: 'line', line: 'quote' })} />
              <Item label="Inline code" close={close} onSelect={run({ kind: 'inline', mark: 'code' })} />
              <Item label="Code block" close={close} onSelect={run({ kind: 'codeBlock' })} />
              <Item label="Horizontal rule" close={close} onSelect={run({ kind: 'rule' })} />
              <MenuRule />
              {CALLOUT_TYPES.map(type => (
                <Item
                  key={type}
                  label={`Callout: ${CALLOUT_LABEL[type]}`}
                  close={close}
                  onSelect={run({ kind: 'callout', type })}
                >
                  <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-sm ${CALLOUT_DOT[type]}`} />
                  <span className="truncate">{`Callout: ${CALLOUT_LABEL[type]}`}</span>
                </Item>
              ))}
              {narrow && moreExtras && moreExtras.length > 0 && <MenuRule />}
              {narrow && moreExtras?.map(x => (
                <Item key={x.label} label={x.label} close={close} onSelect={x.onSelect} />
              ))}
            </>
          );
        }}
      </DropdownMenu>
      <span className="flex-1" />
      {trailing !== undefined && <div className="flex shrink-0 items-center gap-0.5">{trailing}</div>}
    </div>
  );
}
