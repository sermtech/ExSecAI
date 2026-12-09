import { forwardRef } from 'react';
import { Star, type LucideProps } from 'lucide-react';
import { IconButton } from './ui/IconButton';
import { useIsFavorited, useToggleFavorite } from '../hooks/useFavorites';
import type { FavoriteType } from '../lib/types/favorite';

interface FavoriteStarProps {
  type: FavoriteType;
  ref_: string;
  /** The item's name: stored with the favorite and used in the button's accessible name. */
  label: string;
  /** Layout only (margin, flex); IconButton owns size and look. */
  className?: string;
  size?: 'sm' | 'md';
}

// IconButton takes a glyph component, so the filled state is its own glyph.
const FilledStar = forwardRef<SVGSVGElement, Omit<LucideProps, 'ref'>>((props, ref) => (
  <Star ref={ref} {...props} fill="currentColor" />
));
FilledStar.displayName = 'FilledStar';

/**
 * Star toggle on IconButton (44px on a finger, WebKit hit layer): aria-pressed
 * with a filled star when the (type, ref) is favorited. Clicking adds or removes, and
 * never reaches a clickable parent (cards, rows).
 */
export default function FavoriteStar({ type, ref_, label, className, size = 'sm' }: FavoriteStarProps) {
  const existing = useIsFavorited(type, ref_);
  const toggle = useToggleFavorite();
  const favorited = Boolean(existing);

  return (
    <IconButton
      icon={favorited ? FilledStar : Star}
      label={favorited ? `Remove ${label} from favorites` : `Add ${label} to favorites`}
      // aria-pressed, not IconButton's `pressed`: the filled star already says
      // "on", and the accent-tinted pressed box made every favorited row loud.
      aria-pressed={favorited}
      size={size}
      className={className}
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        toggle({ type, ref: ref_, label }, existing);
      }}
    />
  );
}
