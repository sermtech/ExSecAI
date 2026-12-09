/**
 * The browser half of the show_ui component library: the ONE definition in
 * scripts/core/ui-library.js bound to react-lang and the renderers in renderers.tsx
 * (docs/plans/2026-10-08-generative-ui.md 4.2).
 *
 * Loaded only through UiBlocks.tsx's lazy import, so react-lang and recharts stay out of
 * the main chunk.
 */
import './suppressDevtools';
import { createLibrary, defineComponent, type Library } from '@openuidev/react-lang';
import { z } from 'zod';
import { buildUiLibrary } from '../../../../../core/ui-library.js';
import { Stack, Card, Row, Text, Stat, Table, BarChart, LineChart, List, FileCard } from './renderers';

export const uiLibrary = buildUiLibrary<Library>({
  z, defineComponent, createLibrary,
  renderers: { Stack, Card, Row, Text, Stat, Table, BarChart, LineChart, List, FileCard },
});
