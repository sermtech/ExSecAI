/**
 * The two layout pieces every Settings section is built from (calm redesign,
 * 2026-10-27): a SECTION (one entry in the section nav, an `h2`, separated from
 * the next by a hairline) and a BLOCK inside it (an `h3` row with its actions on
 * the right -- a Save, an on/off toggle -- and the fields below). Blocks are
 * separated by hairlines, not drawn as cards, so a section reads as one list.
 *
 * `setting` puts a `data-setting` anchor on the block: the Settings search
 * (settingsIndex.ts) jumps to it and outlines it, and the index test holds the
 * two together.
 */
import { useContext, type ReactNode } from 'react';
import { SectionTitleLevel } from './settingsHeading';

export const LABEL = 'block text-body font-medium text-fg-2';

/** The outline a search result leaves on the setting it jumped to. */
export const FLASH_CLASS = 'ring-2 ring-accent ring-offset-4 ring-offset-bg';

export function SettingsSection({ id, title, description, actions, children }: {
  id: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const headingId = `settings-sec-${id}-title`;
  const asPage = useContext(SectionTitleLevel) === 'page';
  return (
    <section
      id={`settings-sec-${id}`}
      aria-labelledby={headingId}
      className="scroll-mt-16 pb-6 mb-6 border-b border-line last:border-b-0 last:mb-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        {asPage
          ? <h1 id={headingId} className="text-heading font-semibold text-fg">{title}</h1>
          : <h2 id={headingId} className="text-title font-semibold text-fg">{title}</h2>}
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
      {description && <p className="mt-1 text-body text-fg-muted">{description}</p>}
      <div className="mt-2 divide-y divide-line">{children}</div>
    </section>
  );
}

export function SettingsBlock({ title, titleId, description, actions, setting, children }: {
  title?: ReactNode;
  /** Gives the heading an id and makes it a focus target (where focus lands when the control that had it goes away). */
  titleId?: string;
  description?: ReactNode;
  actions?: ReactNode;
  /** Search anchor id (settingsIndex.ts). */
  setting?: string;
  children?: ReactNode;
}) {
  return (
    <div data-setting={setting} className="py-4 first:pt-2 space-y-3 rounded-sm transition-shadow">
      {(title || actions) && (
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
          <div className="min-w-0 flex-1">
            {title && <h3 id={titleId} tabIndex={titleId ? -1 : undefined} className="text-note font-semibold text-fg">{title}</h3>}
            {description && <p className="mt-0.5 text-xs text-fg-muted">{description}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </div>
  );
}
