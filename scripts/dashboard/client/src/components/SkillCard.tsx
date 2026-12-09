import { Zap, Trash2, Download } from 'lucide-react';
import type { SkillSummary } from '../lib/types';
import { useConfirm } from '../contexts/confirm-context-value';
import { Icon } from './ui/Icon';
import { OverflowMenu, type ListRowAction } from './ui/OverflowMenu';

interface SkillCardProps {
  skill: SkillSummary;
  onEdit: (name: string) => void;
  onDelete: (name: string) => void;
  onDownload: (name: string) => void;
  /** Keyboard-nav highlight (useKeyboardNav on the list). */
  highlighted?: boolean;
}

/**
 * One skill as a list ROW (calm redesign), in the row-with-overflow pattern
 * (DESIGN-SYSTEM.md section 9): the name is the one visible action (it opens the
 * editor, read-only for a global skill) and Download / Delete live behind "...".
 * Source and category are plain muted text, not coloured badges, and there is
 * no per-name hue on the edge.
 */
export default function SkillCard({ skill, onEdit, onDelete, onDownload, highlighted = false }: SkillCardProps) {
  const confirm = useConfirm();
  const isGlobal = skill.editable === false;
  const actions: ListRowAction[] = [
    { label: 'Download', icon: Download, onSelect: () => onDownload(skill.name) },
  ];
  if (!isGlobal) {
    actions.push({
      label: 'Delete (move to trash)',
      icon: Trash2,
      danger: true,
      onSelect: async () => {
        const ok = await confirm({
          title: `Move skill "${skill.name}" to trash?`,
          message: 'It will stop loading on Claude and Pi. You can restore it.',
          confirmLabel: 'Delete',
        });
        if (ok) onDelete(skill.name);
      },
    });
  }
  // "Other" is the server's catch-all (194 of 205 skills live): printed on
  // nearly every row it says nothing, so only a real category is shown.
  const category = skill.category && skill.category !== 'Other' ? skill.category : null;
  const meta = [isGlobal ? skill.source : null, category].filter(Boolean).join(' / ');
  return (
    <div
      className={`flex items-stretch gap-3 min-h-11 coarse:min-h-14 px-3 cursor-pointer transition-colors hover:bg-surface-2 ${highlighted ? 'bg-surface-2' : ''}`}
      onClick={() => onEdit(skill.name)}
    >
      {/* The name control is a layer over THIS cell (icon + text), so the
          cell is the target at full row height and the trailing controls
          keep their own boxes. */}
      <div className="relative flex flex-1 min-w-0 items-center gap-3 self-stretch py-2">
        <Icon icon={Zap} size="sm" className="shrink-0 text-fg-muted" />
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline gap-2 min-w-0">
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onEdit(skill.name); }}
              aria-label={`${isGlobal ? 'View' : 'Edit'} ${skill.name}`}
              title={skill.name}
              className="absolute inset-0 rounded-[inherit] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
            />
            {/* A skill name is an id, drawn in mono like an agent id. */}
            <span className="min-w-0 truncate font-mono text-body font-medium text-fg leading-5">{skill.name}</span>
            {meta && (
              <span className="shrink-0 max-w-40 truncate text-cap text-fg-muted" title={meta}>{meta}</span>
            )}
          </div>
          <p className="text-cap text-fg-2 truncate coarse:whitespace-normal coarse:line-clamp-2">
            {skill.instructions || 'No description'}
          </p>
        </div>
      </div>
      {/* Wrapper stops the trigger click from bubbling to the row (which opens
          the editor). The menu panel is portaled, so its items never bubble here. */}
      <span className="shrink-0 self-center" onClick={(e) => e.stopPropagation()}>
        <OverflowMenu label={skill.name} size="sm" panelClassName="w-52" actions={actions} />
      </span>
    </div>
  );
}
