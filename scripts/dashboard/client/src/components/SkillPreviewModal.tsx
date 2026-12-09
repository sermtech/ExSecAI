import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Download, Check, Star, User, Clock, ArrowUpCircle } from 'lucide-react';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useSkillPreview, useRegistrySkillDetail, useConfirmedInstall, registryErrorText, registryMatches } from '../hooks/useRegistry';
import { frontmatterRange } from '../lib/prose-decorations';
import MarkdownView from './markdown/MarkdownView';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { Icon } from './ui/Icon';

interface SkillPreviewModalProps {
  isOpen: boolean;
  /** `registryRef(skill)`: `@owner/slug`, or the slug when there is no owner (LIBA-02). */
  skillRef: string;
  registry: 'clawhub' | 'clawhub-core';
  onClose: () => void;
  installedVersion?: string;
}

/**
 * SKILL.md opens with YAML frontmatter, which markdown renders as one run-on
 * paragraph (LIBA-21). Lift it out: the body renders as markdown, and the
 * frontmatter's one-line `key: value` fields become a small list above it.
 */
function splitFrontmatter(content: string): { fields: [string, string][]; body: string } {
  const range = frontmatterRange(content);
  if (!range) return { fields: [], body: content };
  const fields: [string, string][] = [];
  for (const line of content.slice(0, range.to).split('\n').slice(1, -1)) {
    const m = /^([A-Za-z][\w-]*):\s*(.+)$/.exec(line.trim());
    if (m) fields.push([m[1], m[2].replace(/^(['"])(.*)\1$/, '$2')]);
  }
  return { fields, body: content.slice(range.to).replace(/^\r?\n/, '') };
}

export default function SkillPreviewModal({ isOpen, skillRef, registry, onClose, installedVersion }: SkillPreviewModalProps) {
  // The skill shown. It starts as the one opened (a caller opening another
  // skill remounts the modal with a new `key`), and becomes the owner's pick
  // when the registry answers that several skills share a bare slug (LIBA-02).
  const [ref, setRef] = useState(skillRef);
  const { data: preview, isLoading: previewLoading, error: previewError } = useSkillPreview(isOpen ? ref : null, registry);
  const { data: details, error: detailError } = useRegistrySkillDetail(isOpen ? ref : null, registry);
  const { install, isPending: installing } = useConfirmedInstall();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useFocusTrap(dialogRef, isOpen);
  // Focus starts on Close, never on Install: the trap focuses the first
  // control (Install), so one Enter installed machine-wide (LIBA-04). Declared
  // after the trap so it runs later and wins (ui/AGENTS.md).
  useEffect(() => {
    if (isOpen) closeRef.current?.focus();
  }, [isOpen]);
  const doc = useMemo(() => splitFrontmatter(preview?.content ?? ''), [preview?.content]);
  // Either read failing means we cannot say what would be installed.
  const loadError = previewError ?? detailError;
  const matches = registryMatches(loadError);

  // Keyboard handler
  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  const handleInstall = () => install(ref, registry, details?.name || ref);

  if (!isOpen) return null;

  const isInstalled = !!installedVersion || details?.installed;

  return createPortal(
    <div className="fixed inset-0 z-modal flex items-center justify-center p-4 max-md:p-0">
      <div className="absolute inset-0 bg-scrim" onClick={onClose} />

      {/* Full screen on a phone (LIBA-22): a centred card left a strip of page
          around a document that needs every pixel. */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="skill-preview-title"
        className="relative w-full max-w-4xl h-[85dvh] max-md:h-dvh max-md:max-w-none max-md:rounded-none max-md:border-0 max-md:pt-[env(safe-area-inset-top)] bg-surface border border-line rounded-xl shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-line shrink-0">
          <div className="flex items-baseline gap-2 min-w-0">
            <span id="skill-preview-title" className="text-note font-semibold text-fg truncate">{details?.name || ref}</span>
            <span className="text-cap text-fg-muted shrink-0">
              {registry === 'clawhub-core' ? 'Core' : 'ClawHub'}
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {isInstalled ? (
              <span className="inline-flex items-center gap-1.5 px-2 text-body font-medium text-ok">
                <Icon icon={Check} size="sm" /> Installed
              </span>
            ) : (
              <Button
                variant="primary"
                size="sm"
                icon={Download}
                loading={installing}
                disabled={!!loadError || previewLoading}
                title={loadError ? 'Cannot install: the registry did not return this skill' : undefined}
                onClick={handleInstall}
              >
                {installing ? 'Installing...' : 'Install'}
              </Button>
            )}
            <IconButton ref={closeRef} icon={X} label="Close" onClick={onClose} />
          </div>
        </div>

        {/* Metadata bar */}
        {details && (
          <div className="flex items-center gap-x-4 gap-y-1 px-4 py-2 border-b border-line text-cap text-fg-muted shrink-0 flex-wrap">
            {details.author && (
              <span className="inline-flex items-center gap-1">
                <Icon icon={User} size="xs" /> {details.author}
              </span>
            )}
            {details.latestVersion && (
              <span className="font-mono tabular-nums">v{details.latestVersion}</span>
            )}
            {details.stars > 0 && (
              <span className="inline-flex items-center gap-1" title="Stars">
                <Icon icon={Star} size="xs" /> <span className="font-mono tabular-nums">{details.stars}</span>
              </span>
            )}
            {details.downloadCount > 0 && (
              <span className="inline-flex items-center gap-1" title="Downloads">
                <Icon icon={Download} size="xs" /> <span className="font-mono tabular-nums">{details.downloadCount.toLocaleString()}</span>
              </span>
            )}
            {details.updatedAt && (
              <span className="inline-flex items-center gap-1" title="Updated">
                <Icon icon={Clock} size="xs" /> <span className="font-mono tabular-nums">{new Date(details.updatedAt).toLocaleDateString()}</span>
              </span>
            )}
            {installedVersion && (
              <span className="inline-flex items-center gap-1 text-ok">
                <Icon icon={Check} size="xs" /> Installed <span className="font-mono tabular-nums">v{installedVersion}</span>
                {details.latestVersion && details.latestVersion !== installedVersion && (
                  <span className="inline-flex items-center gap-0.5 text-warn">
                    <Icon icon={ArrowUpCircle} size="xs" /> Update available
                  </span>
                )}
              </span>
            )}
            {details.tags && details.tags.length > 0 && (
              <span className="text-fg-muted">
                {details.tags.slice(0, 5).join(', ')}
              </span>
            )}
          </div>
        )}

        {/* Content */}
        <div className="flex-1 min-h-0 overflow-auto p-4">
          {previewLoading && (
            <div className="h-full flex items-center justify-center text-body text-fg-2">
              Loading skill preview...
            </div>
          )}

          {/* A failed read must say so; "No preview available" read as an
              empty skill when the registry had refused the request. */}
          {!previewLoading && loadError && (
            <div className="h-full flex flex-col items-center justify-center gap-3 text-center px-4">
              <p role="alert" className="text-body text-err">{registryErrorText(loadError)}</p>
              {matches.length > 0 && (
                <ul aria-label="Skills with this name" className="flex flex-wrap justify-center gap-2">
                  {matches.map(m => (
                    <li key={m.ref}>
                      <Button size="sm" variant="ghost" onClick={() => setRef(m.ref)}>{m.ref}</Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {!previewLoading && !loadError && preview?.content && (
            <>
              {doc.fields.length > 0 && (
                <dl className="mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-lg border border-line px-3 py-2 text-cap">
                  {doc.fields.map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="font-mono text-fg-muted">{k}</dt>
                      <dd className="text-fg-2 break-words min-w-0">{v}</dd>
                    </div>
                  ))}
                </dl>
              )}
              <MarkdownView>{doc.body}</MarkdownView>
            </>
          )}

          {!previewLoading && !loadError && !preview?.content && (
            <div className="h-full flex items-center justify-center text-body text-fg-2">
              No preview available
            </div>
          )}
        </div>

        {/* Status bar */}
        <div className="h-6 border-t border-line flex items-center justify-between px-3 text-cap text-fg-muted bg-surface-2 shrink-0">
          <span>SKILL.md preview</span>
          <span className="hidden fine:inline">Esc to close</span>
        </div>
      </div>
    </div>,
    document.body
  );
}
