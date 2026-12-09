/**
 * The ONE definition of the components `show_ui` may use
 * (docs/plans/2026-10-08-generative-ui.md 4.2). It drives three things that must agree:
 * the grammar in the tool's description, the server's validation, and the browser's
 * renderer.
 *
 * Everything framework-specific is INJECTED: the server passes `@openuidev/lang-core` and
 * no renderers (`show-ui-tool.js`), the client passes `@openuidev/react-lang` and React
 * components (`components/generative-ui/uiLibrary.tsx`). Each side brings its own zod, so
 * a bundle never holds two zod instances and nothing here imports a package.
 *
 * Display only in v1: no buttons, forms, Query or Mutation.
 */

export const UI_ROOT = 'Stack';
export const UI_COMPONENT_NAMES = Object.freeze([
  'Stack', 'Card', 'Row', 'Text', 'Stat', 'Table', 'BarChart', 'LineChart', 'List', 'FileCard',
]);

/**
 * @param {{ z: any, defineComponent: Function, createLibrary: Function, renderers?: Record<string, unknown> }} deps
 * @returns the OpenUI library (`createLibrary`'s result)
 */
export function buildUiLibrary({ z, defineComponent, createLibrary, renderers = {} }) {
  const def = (name, description, props) =>
    defineComponent({ name, description, props, component: renderers[name] ?? null });

  const tone = z.enum(['neutral', 'good', 'warn', 'bad']);
  const series = z.object({
    name: z.string(),
    values: z.array(z.number()),
  });

  const Text = def('Text', 'A short paragraph. Links may be markdown, [label](https://...), or a bare URL; no other markdown (it shows as typed).', z.object({
    content: z.string(),
    tone: tone.optional(),
  }));
  const Stat = def('Stat', 'One headline figure with its label, e.g. Stat("Unread", "12", "+3 today", "warn").', z.object({
    label: z.string(),
    value: z.string(),
    note: z.string().optional(),
    tone: tone.optional(),
  }));
  const Table = def('Table', 'A table: one header per column, each row has one cell per column. A text cell may hold a link: [label](https://...) or a bare URL.', z.object({
    columns: z.array(z.string()),
    rows: z.array(z.array(z.union([z.string(), z.number()]))),
    caption: z.string().optional(),
  }));
  const BarChart = def('BarChart', 'Bar chart: labels are the categories; each series has one value per label.', z.object({
    labels: z.array(z.string()),
    series: z.array(series),
    title: z.string().optional(),
  }));
  const LineChart = def('LineChart', 'Line chart for a trend over time: labels are the x-axis points; each series has one value per label.', z.object({
    labels: z.array(z.string()),
    series: z.array(series),
    title: z.string().optional(),
  }));
  const List = def('List', 'A bulleted list, or numbered when ordered is true. An item may hold a link: [label](https://...).', z.object({
    items: z.array(z.string()),
    ordered: z.boolean().optional(),
  }));

  const FileCard = def('FileCard', 'A file the owner can open in the file viewer (image, PDF, text, audio, video): path is RELATIVE to the data root, e.g. FileCard("DOWNLOADS/report.pdf", "Q3 report"). An image shows its thumbnail. Save the file under the data root first; a web URL or a path outside the data root does not open.', z.object({
    path: z.string(),
    title: z.string().optional(),
  }));

  const leaf = z.union([Text.ref, Stat.ref, Table.ref, BarChart.ref, LineChart.ref, List.ref, FileCard.ref]);
  const Row = def('Row', 'Places its children side by side, e.g. several Stat figures.', z.object({
    children: z.array(leaf),
  }));
  const Card = def('Card', 'A titled panel holding other components.', z.object({
    title: z.string(),
    children: z.array(z.union([Row.ref, leaf])),
    subtitle: z.string().optional(),
  }));
  const Stack = def('Stack', 'The root: its children top to bottom.', z.object({
    children: z.array(z.union([Card.ref, Row.ref, leaf])),
  }));

  return createLibrary({
    components: [Stack, Card, Row, Text, Stat, Table, BarChart, LineChart, List, FileCard],
    root: UI_ROOT,
  });
}
