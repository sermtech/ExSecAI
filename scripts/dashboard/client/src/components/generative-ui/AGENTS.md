# components/generative-ui -- show_ui blocks

## Purpose

- Draws the blocks the agent shows with the `show_ui` tool (tables, charts, figures,
  titled panels) on every chat surface and in Live Assist cards. Plan:
  `docs/plans/2026-10-08-generative-ui.md`.

## Ownership

- `UiBlocks.tsx` -- the ONE entry point (`<UiBlocks blocks={...} />`); returns null with no
  blocks and lazy-loads the view, so react-lang and recharts load only when a block exists
  (measured 2026-10-08: a 470 KB / 119 KB gzip chunk, absent from the entry bundle).
- `UiBlockView.tsx` -- react-lang's `Renderer` per block inside `BlockBoundary`.
- `uiLibrary.ts` -- binds `scripts/core/ui-library.js` (the ONE component definition) to
  react-lang and the renderers. `renderers.tsx` -- how each component LOOKS.
- `suppressDevtools.ts` -- keeps OpenUI's dev inspector off the dev server.
- Callers: `components/chat/ChatMessageList.tsx`, `components/live-assist/DetailPanel.tsx`.
- Walk (real browser, throwaway root seeded from two live General chats, sends nothing):
  `node test/manual/chat-split-openui-walk.mjs` -- also covers the split pinned pane.

## Local Contracts

- **Names, props and descriptions live in `scripts/core/ui-library.js`, never here.** A
  renderer added here without an entry there is never offered to the model; an entry
  there without a renderer here is refused by nothing and renders nothing. Add both.
- **Display only.** No forms, `Query` or `Mutation`: nothing a block does may act or
  write. The one control is `FileCard`'s button, which OPENS `FilePreviewModal readOnly`
  (no Edit, no Delete) on a data-root path through `/api/files/content`; an image shows
  its thumbnail from the same route (`?raw=1`). `isStreaming` is always false, because a
  block arrives whole at `tool_end`.
- **Links (owner, 2026-11-01).** `Text`, `List` items and string `Table` cells render
  through `MarkdownView inline`: `[label](https://...)`, `<url>` and bare URLs are links
  that open a new tab; every other markdown construct shows as typed. Numbers stay plain.
- **A failure is shown, never swallowed.** `BlockBoundary` prints the error and the
  source inside that block only; the server already refused invalid programs, so this
  catches renderer bugs and version skew.
- **Fit, do not scroll.** The shell clips sideways overflow (`components/ui/AGENTS.md`):
  `Table` is `table-fixed w-full` with wrapping cells, `Row` wraps, every child is `min-w-0`.
- **Every module importing a react-lang VALUE imports `./suppressDevtools` FIRST.**
  react-lang mounts its Inspect widget in development unless the flag is set when it
  evaluates. Type-only imports (`renderers.tsx`) need no guard.
- Colours are theme tokens only (`--chart-1..5`, `--status-*`, `--text-*`), per the style
  contract.

## Work Guidance

## Verification

- `npx vitest run src/components/generative-ui src/components/live-assist/DetailPanel.test.tsx src/components/chat/ChatMessageList.test.tsx`
- Server half: `npx tsx --test test/show-ui-tool.test.js test/agent-activity.test.js test/live-assist-ui.test.js`

## Child DOX Index

No child AGENTS.md.
