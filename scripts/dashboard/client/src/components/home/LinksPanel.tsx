import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ExternalLink, FileText, Link2 } from 'lucide-react';
import { HomeSection } from './HomeSection';
import { ASIDE_LINK, EXTERNAL_LINK, HOME_LIST, HOME_ROW_LINK } from './home-ui';
import { EmptyRow, MoreLine } from './TodayBits';
import { NotLoadedRow, SkeletonRows } from './RowStates';
import { sliceRows } from './today-model';
import { Icon } from '../ui/Icon';
import QuickMenu from '../QuickMenu';
import { useFavorites } from '../../hooks/useFavorites';
import { isInAppRoute } from '../../lib/favorites-model';
import type { Favorite } from '../../lib/types/favorite';

/**
 * Notes and links: the owner's existing Favorites (`CONFIG/favorites.json`),
 * not a second link store. Only the kinds that OPEN something are rows -- a
 * file (the dashboard file viewer), an in-app page, an external link; a prompt
 * or task favorite RUNS something, which a glance list must not do on a click.
 * "Edit" opens the one favorites editor there is: the header Quick menu, in
 * Edit mode, anchored here.
 */
export function LinksPanel({ rows }: { rows: number }) {
  const favQ = useFavorites();
  const [editing, setEditing] = useState(false);
  const editRef = useRef<HTMLButtonElement>(null);
  const links = (favQ.data ?? []).filter(
    (f) => f.type === 'file' || f.type === 'url' || (f.type === 'page' && isInAppRoute(f.ref)),
  );
  const { shown, more } = sliceRows(links, rows);

  return (
    <HomeSection
      title="Notes and links"
      aside={<button ref={editRef} type="button" className={ASIDE_LINK} onClick={() => setEditing(true)}>Edit</button>}
    >
      {favQ.data === undefined
        ? favQ.isError ? <NotLoadedRow /> : <SkeletonRows count={Math.min(rows, 3)} />
        : shown.length === 0
          ? <EmptyRow>No notes or links yet. Star a file or page, or add a link with Edit.</EmptyRow>
          : (
            <div className={HOME_LIST}>
              {shown.map((f) => <FavoriteRow key={f.id} fav={f} />)}
            </div>
          )}
      {more > 0 && <MoreLine><span className="font-mono tabular-nums">{more}</span> more in the Quick menu</MoreLine>}
      {editing && <QuickMenu onClose={() => setEditing(false)} anchorRef={editRef} startEditing />}
    </HomeSection>
  );
}

function FavoriteRow({ fav }: { fav: Favorite }) {
  const body = (
    <>
      <Icon icon={fav.type === 'file' ? FileText : Link2} size="sm" className="text-fg-2" />
      <span className="flex-1 min-w-0 truncate text-body text-fg" title={fav.ref}>{fav.label}</span>
      <span className="shrink-0 text-cap text-fg-muted inline-flex items-center gap-1">
        {fav.group}
        {fav.type === 'url' && <Icon icon={ExternalLink} size="xs" label="Opens in a new tab" />}
      </span>
    </>
  );
  if (fav.type === 'url') return <a href={fav.ref} {...EXTERNAL_LINK} className={HOME_ROW_LINK}>{body}</a>;
  const to = fav.type === 'file' ? `/files?path=${encodeURIComponent(fav.ref)}` : fav.ref;
  return <Link to={to} className={HOME_ROW_LINK}>{body}</Link>;
}
