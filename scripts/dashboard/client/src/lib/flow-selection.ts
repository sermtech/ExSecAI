/**
 * What `/automations/:name` selects.
 *
 * ONE route parameter carrying `automation:<name>` or `workflow:<folder>`,
 * rather than two routes, because the two are one thing to the page and the
 * prefix is the only bit that differs.
 *
 * Its own module because the page may export only components (Fast Refresh),
 * and because a URL parser is exactly the kind of thing worth testing without
 * mounting React.
 */

export type Selection = { kind: 'automation' | 'workflow'; name: string };

/** A bare name with no prefix reads as an AUTOMATION, so a hand-typed URL works. */
export function parseSelection(name: string | undefined): Selection | null {
  if (!name) return null;
  const i = name.indexOf(':');
  if (i < 0) return { kind: 'automation', name };
  return {
    kind: name.slice(0, i) === 'workflow' ? 'workflow' : 'automation',
    name: name.slice(i + 1),
  };
}

export const selectionPath = (sel: Selection) => `/automations/${sel.kind}:${sel.name}`;
