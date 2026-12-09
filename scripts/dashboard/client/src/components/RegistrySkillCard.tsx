import { Download, Star, Check, ArrowUpCircle, Zap } from 'lucide-react';
import type { RegistrySkill } from '../lib/types';
import { registryRef } from '../lib/api/registry';
import { Button } from './ui/Button';
import { Icon } from './ui/Icon';

interface RegistrySkillCardProps {
  skill: RegistrySkill;
  installedVersion?: string;
  hasUpdate?: boolean;
  /** Called with `registryRef(skill)`: a bare slug may name several skills (LIBA-02). */
  onPreview: (ref: string) => void;
  onInstall: (ref: string) => void;
  /** Called with the slug: an update is keyed by the installed skill's folder. */
  onUpdate?: (slug: string) => void;
  installing?: boolean;
}

function formatCount(n: number): string {
  if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
  return String(n);
}

/**
 * One registry skill as a list ROW (calm redesign): the name opens the preview,
 * and ONE action stays visible -- Install, Update, or the read-only "Installed"
 * status. Install is a neutral button: the marketplace has no accent fill.
 */
export default function RegistrySkillCard({
  skill,
  installedVersion,
  hasUpdate,
  onPreview,
  onInstall,
  onUpdate,
  installing,
}: RegistrySkillCardProps) {
  const isInstalled = !!installedVersion || skill.installed;

  return (
    <div className="flex items-stretch gap-3 min-h-11 px-3 hover:bg-surface-2 transition-colors">
      {/* The name control is a layer over THIS cell (icon + text), so the
          cell is the target at full row height and the trailing controls
          keep their own boxes. */}
      <div className="relative flex flex-1 min-w-0 items-center gap-3 self-stretch py-2">
        <Icon icon={Zap} size="sm" className="shrink-0 text-fg-muted" />
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline gap-2 min-w-0">
            <button
              type="button"
              onClick={() => onPreview(registryRef(skill))}
              aria-label={`Preview ${skill.name}`}
              title={skill.name}
              className="absolute inset-0 rounded-[inherit] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
            />
            <span className="min-w-0 truncate text-body font-medium text-fg leading-5">{skill.name}</span>
            <span className="shrink-0 text-cap text-fg-muted">{skill.registry === 'clawhub-core' ? 'Core' : 'ClawHub'}</span>
          </div>
          <p className="text-cap text-fg-2 truncate coarse:whitespace-normal coarse:line-clamp-2">
            {skill.description || 'No description'}
          </p>
          <p className="flex flex-wrap items-center gap-x-2 text-cap text-fg-muted">
            {skill.author && <span>{skill.author}</span>}
            {skill.latestVersion && <span className="font-mono tabular-nums">v{skill.latestVersion}</span>}
            {skill.stars > 0 && (
              <span className="inline-flex items-center gap-1" title="Stars">
                <Icon icon={Star} size="xs" /> <span className="font-mono tabular-nums">{formatCount(skill.stars)}</span>
              </span>
            )}
            {skill.downloadCount > 0 && (
              <span className="inline-flex items-center gap-1" title="Downloads">
                <Icon icon={Download} size="xs" /> <span className="font-mono tabular-nums">{formatCount(skill.downloadCount)}</span>
              </span>
            )}
          </p>
        </div>
      </div>
      <span className="shrink-0 self-center">
        {isInstalled && !hasUpdate ? (
          <span className="inline-flex items-center gap-1 px-2 text-cap font-medium text-ok">
            <Icon icon={Check} size="xs" /> Installed
          </span>
        ) : hasUpdate ? (
          <Button size="sm" icon={ArrowUpCircle} onClick={() => onUpdate?.(skill.slug)}>
            Update
          </Button>
        ) : (
          <Button size="sm" variant="ghost" loading={installing} onClick={() => onInstall(registryRef(skill))}>
            {installing ? 'Installing...' : 'Install'}
          </Button>
        )}
      </span>
    </div>
  );
}
