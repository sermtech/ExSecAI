import type { BlockKind } from '../../../lib/types/lesson';
import ModalOverlay from './ModalOverlay';

export interface AddBlockMenuProps {
  onPick: (kind: BlockKind) => void;
  onClose: () => void;
}

// All 11 block kinds with human labels, in a small overlay menu.
const KINDS: { kind: BlockKind; label: string }[] = [
  { kind: 'paragraph', label: 'Paragraph' },
  { kind: 'heading', label: 'Section heading' },
  { kind: 'callout', label: 'Callout' },
  { kind: 'list', label: 'List' },
  { kind: 'keyterms', label: 'Key terms' },
  { kind: 'image', label: 'Image' },
  { kind: 'video', label: 'Video' },
  { kind: 'widget', label: 'Interactive widget' },
  { kind: 'quiz', label: 'Quiz' },
  { kind: 'flashcard', label: 'Flashcard' },
  { kind: 'embed', label: 'Embedded resource' },
  { kind: 'drawing', label: 'Drawing' },
];

export default function AddBlockMenu({ onPick, onClose }: AddBlockMenuProps) {
  return (
    <ModalOverlay testId="add-block-menu" role="menu" ariaLabel="Add block" onClose={onClose}>
      <div className="relative flex flex-col w-[min(260px,94vw)] max-h-[70vh] overflow-y-auto rounded-xl border border-line bg-surface shadow-lg py-1">
        {KINDS.map(({ kind, label }) => (
          <button
            key={kind}
            type="button"
            role="menuitem"
            className="text-left px-3 py-2 coarse:min-h-11 text-body text-fg hover:bg-surface-2 transition-press duration-100 active:scale-[0.97]"
            onClick={() => onPick(kind)}
          >
            {label}
          </button>
        ))}
      </div>
    </ModalOverlay>
  );
}
