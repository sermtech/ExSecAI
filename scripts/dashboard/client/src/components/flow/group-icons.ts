import { BookOpen, Send, Sparkles, Split, Zap, type LucideIcon } from 'lucide-react';

import type { CatalogGroup } from '../../lib/types';

/**
 * The icon of a typed node's catalog GROUP, shared by the canvas card and the node
 * creator so a node looks the same in the panel as on the canvas. Five groups, fixed
 * by the catalog's own `CatalogGroup`; no node type is named here, so a new type in a
 * known group needs no change. A node with no catalog entry -- and the trigger, merge,
 * note and attachment, which are not catalog types -- keep `FlowNodeCard`'s `ICONS`.
 */
export const GROUP_ICONS: Record<CatalogGroup, LucideIcon> = {
  read: BookOpen,
  logic: Split,
  think: Sparkles,
  act: Zap,
  report: Send,
};
