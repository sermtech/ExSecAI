import { createContext } from 'react';
import type { BlockKind } from './logic';

export type Mode = 'read' | 'edit' | 'present';

export interface SelMeta {
  kind: BlockKind;
  label: string;
  blockTitle?: string;
}

export interface SelCtxValue {
  readOnly: boolean;
  mode: Mode;
  isSelected: (id: string) => boolean;
  isHighlighted: (id: string) => boolean;
  select: (id: string, meta: SelMeta, additive: boolean) => void;
  register: (id: string, el: HTMLElement | null, meta: SelMeta) => void;
}

export const SelContext = createContext<SelCtxValue | null>(null);
