# components/flow -- the one graph canvas (n8n-style)

## Purpose

- The app's only graph canvas: Automations, the Workflows page (moving onto it) and `/flows` (ICM flows and runs)
  all draw here. Look and behaviour follow n8n.

## Ownership

- Governs: `components/flow/*`, and the canvas adapters `lib/flow-graph.ts` (automations) and `lib/icm-graph.ts`
  (ICM).
- Binding vision, decisions C1-C10 and user stories US-1..US-8: `docs/design/flow-canvas/VISION.md` (repo root).
  Read it before changing anything here; change it FIRST to deviate.
- Parent `client/src/AGENTS.md` owns the detailed contracts written before this file (node view, Tidy, references,
  preview, the `/flows` paragraph under its Automations sections); this file wins on a conflict about the canvas.

## Local Contracts

- One canvas (C1): extend `FlowCanvas`, `FlowNodeCard`, `FlowEdge`, `AddNodeMenu`, `NodeView`; never add a second
  canvas or a page-local copy. `WorkflowEditor` is retiring onto this folder (US-8).
- Data comes in through an adapter (`toGraph`-style function in `lib/`); the canvas never reads files or APIs for
  a source format itself. ICM goes only through `/api/icm/*`, which spawns `icm.py` (C3); no ICM parsing here.
- Markdown editing only through `components/markdown` `MarkdownEditor` (C5). Saves send the sha the editor opened
  with (C6). On a run only the step's PROJECT.md section is written ("Customize for this project"); FLOW.md and
  pieces are edited from the kit view, whose writes send `shared: true` (the server requires it for anything under
  the skill repo), and the shared piece also needs the unlock (C7). Customize opens on the existing section or
  empty, never a copy of the piece. Runs are read-only on the canvas; the drift banner's Refresh checklist
  (`POST /api/icm/refresh`) is offered only when PROJECT.md is the sole drifted file (C8).
- `FlowCanvas` takes an optional `onContextMenu({ nodeId | null, point, opener })`: right-click on a node or the
  background, or Shift+F10 / the Menu key on the canvas surface (same rule as Enter). The page renders the menu
  with `ui/ContextMenu`; absent, the browser's own menu stays. No edge menu. On `/flows` its items are the page's
  kit actions (the same functions the edit bar calls; US-11), never a second implementation.
- Shortcuts fire only on the canvas surface, never in text fields, dialogs or other tabs (C9).
- Tests and walks never write the live data root, `layout.json`, or the skill's real `kits/` and `library/` (C10).

## Work Guidance

- Compare a visual change against `docs/design/flow-canvas/ref/` (n8n images) and keep `gap-list.md` honest.
- Walk on a Vite dev server on a free port (never 8765) against a throwaway copy; `EXSECAI_ICM_SKILL_DIR` points
  the server at a copy of the skill.

## Verification

- `npx vitest run src/components/flow/ src/lib/flow-graph.test.ts src/lib/icm-graph.test.ts src/lib/graph-edit.test.ts src/pages/FlowsPage.drift.test.tsx`
- `node --import tsx/esm --test test/icm-routes.test.js` (repo root) for the ICM routes.
- `npx tsc -b`; full `npx vitest run` before a dist rebuild, then `npm run gate:phone`.

## Child DOX Index

No child AGENTS.md yet.
