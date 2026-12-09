# components/ui -- design system, motion, layout and interaction primitives

## Purpose

- The shared interaction and layout primitives, and the design rules that every
  surface in the client must satisfy: phone layout, motion, drag, focus,
  confirmation, and the style contract that is enforced as a test.

## Ownership

- `components/ui/**` (including `BottomSheet.tsx`), plus the cross-cutting hooks
  `usePointerDrag`, `useFocusTrap` and `useConfirm`, and `lib/motion.ts`.
- These rules bind every component in `src/`, not just this directory.
- Gallery of every primitive: `/design` (`pages/DesignGalleryPage.tsx`).

## Local Contracts

- THE DESIGN SYSTEM IS `docs/design/DESIGN-SYSTEM.md`. New UI follows it. Landed and binding:
  P0 (phone header), P1 (vocabulary), P2 (primitives), calm house rules C1-C10.
- C1: one accent-filled control per screen (the primary action); otherwise accent marks only
  live/running state. A pressed toggle is neutral (`PRESSED_CLASS`), never an accent fill.
- C2: at most one pulsing thing per view, only on something live; `prefers-reduced-motion`
  stops every pulse and spring.
- C3: state is never colour alone: glyph plus sentence-case word. ONE vocabulary per area family
  (build area: `components/flow/status-word.ts` + `StatusWord`, counts via `StatusCount`). A
  second status vocabulary is a defect. Owner-approved exceptions: location glyphs and the
  microphone (`components/VoiceInput.tsx`), words in `title` + `aria-label`.
- C4 no glass / chip zoo (selection `bg-surface-2 text-fg`); C5 priority is a word; C6 red only
  on the menu item and confirm; C7 headings sentence case 13-14px/600; C8 mono only for machine
  values; C9 dot grid only on canvases and empty states; C10 Ambient lattice untouched.
- NOT machine-checked: C1, C2, C3, C7.
- P1 vocabulary (`index.css`): semantic colour utilities (`bg`, `surface`, `surface-2`, `fg`,
  `fg-2`, `fg-muted`, `line`, `line-strong`, `accent`, `on-accent`, `ok`, `warn`, `err`,
  `on-err`, `info`), pointer variants `coarse:` / `fine:`, type steps `text-title`,
  `text-heading`, `text-display`.
- Layers: `z-sticky` 10, `z-raised` 20, `z-popover` 30, `z-header` 40, `z-dropdown` 50,
  `z-overlay` 60, `z-modal` 70, `z-toast` 80, `z-max` 90. A MODAL renders through
  `createPortal(..., document.body)`, never in place.
- New code writes these instead of `text-[var(--x)]`, a raw `z-[N]` or a width query for touch
  size.
- EVERY BACKDROP IS `bg-scrim`, never `bg-black/N` (keep any `backdrop-blur-*` beside it);
  enforced by `lib/style-contract.test.ts` ("dialog backdrops").
- Touch type steps grow ~1px on a finger: check new rows at 375.
- P2 PRIMITIVES -- BUILD WITH THESE, DO NOT HAND-ROLL. `Icon` sizes xs 12 / sm 16 / md 20 /
  lg 24 / `auto`; aria-hidden unless `label`.
- `Button` (primary, secondary, ghost, danger; sm/md/lg; 44 on a finger; `pressed` = toggle,
  never hand-combine `CONTROL_BASE`). `IconButton` `label` is REQUIRED (becomes `aria-label` and
  `title`). A caller's own `aria-pressed` survives when `pressed` is not given.
- `ListRow`: one visible primary action plus a "..." overflow.
- `OverflowMenu` is THE one "..." button + menu. `ContextMenu` is THE one point-anchored menu;
  every item must also exist elsewhere (touch).
- `TouchCheckbox` replaces every native `<input type="checkbox">`; tests read `aria-checked`.
  The markdown task checkbox is its DOM twin (`.cm-task-checkbox`).
- Menus and sheets are NOT new primitives: use `components/DropdownMenu.tsx` and
  `ui/BottomSheet.tsx`.
- `Button`/`IconButton` share `CONTROL_BASE` / `VARIANT_CLASS` / `PRESSED_CLASS`. Caller
  `className` is for layout only, never to restyle a variant or size; add a variant instead.
- Never position a primitive with `absolute` (it carries `relative`); wrap it in an absolutely
  positioned element.
- `ui/touch.ts` is THE ONE definition of `TOUCH_HIT` and `HOVER_REVEAL` (no transition; a
  hand-rolled control adds `transition-opacity`). Do not copy either string into a file.
- `DENSE_HIT` is the ONE sanctioned exception to Rule H2 (owner ruling): chat navigator rows and
  group headers, `TerminalCloseButton dense`, and the file tree rows (`files/FileTreePanel.tsx`,
  `OverflowMenu dense`). The row carries `data-touch-dense`; any other use needs a new owner
  ruling here.
- A control clipped to nothing fails the touch gate (`clipped`, `--max-clipped` 0 under
  `--gate`). Give an overflow menu its own `shrink-0` slot; let text (`flex-1 min-w-0 truncate`)
  give way.
- `components/BottomNav.tsx` is `fixed bottom-0 left-0 w-screen`, NEVER `right-0`
  (`BottomNav.test.tsx` pins it).
- Phone header: `[ExSecAI] ... [quick] [Phoenix|Rec] [rec signals] [status key]`; no hamburger,
  no sidebar below lg (navigate by `BottomNav` and `/more`). Fast, Location, scheduler,
  heartbeat, theme, services and Run now live in the STATUS ISLAND (`shell/StatusIsland.tsx`).
- QUICK FAVORITES IS ALWAYS ONE TAP; PHOENIX AND REC NEVER FOLD (`HeaderTransport`). Every header
  control is 44x44; height adds `env(safe-area-inset-top)`; icon-only controls carry
  `aria-label` AND `title` naming CURRENT state.
- The last row clears the tab bar (Rule A2): below lg `calc(5.5rem + env(safe-area-inset-bottom))`,
  from lg `pb-22`. Full-bleed routes clear exactly the bar.
- Header LEFT cluster is `min-w-0`, page title `truncate min-w-0` with a `title` attribute.
  Anything new in this header comes out of the title.
- G5 measures the HIT AREA, not the ink. Mechanisms in order: `min-w-[44px]`/`min-h-[44px]` (no
  background); vertical-only `::before` overlay (filled control); `.touch-compact` outside the
  shell. `.touch-compact-sm` is DELETED; `.touch-target` is a different class.
- WEBKIT HIT-TESTS THE ROUNDED SHAPE: use a square `before:absolute before:-inset-px` layer;
  test in WebKit.
- Scope compact-only `display` changes with `max-lg:` (`test/manual/desktop-geometry.mjs`).
- Deliberately under 44: the FullCalendar month grid. A link-only list item or paragraph gets a
  44px row (`markdown/AGENTS.md`). Hover-only affordances and right-click-only menus are
  unreachable on touch (`hoverOnly` stays zero).
- Truncation must look truncated. Grid items need `min-w-0`.
- An inner `overflow-x-auto` does NOT rescue content from the shell's `overflow-x-clip`: below
  `lg` content must FIT; the `lg:` half restores desktop.
- A `<select>` needs `min-w-0`. A sweep animates `background-position`, not `transform`.
- `/files` and `/ide` are FULL-BLEED (`Layout.tsx#fullBleed`): `flex-1 min-h-0`.
- THE STYLE CONTRACT IS A TEST (`lib/style-contract.test.ts`); read it before styling:
  1. every `var(--token)` without a fallback must be declared;
  2. no `white/N` alpha utilities (use `--surface-wash`, `--nav-hover-bg`, `--surface-strong`;
     allowlist lives IN THE TEST);
  3. never `transition-transform` beside another `transition-*`; use `.transition-press`, never
     `transition-all`;
  4. a solid fill takes its ink token: `text-on-accent`, `text-on-err`; `NOT_YET_MIGRATED` may
     only shrink.
- NEVER size the header with `sm:`/`md:`/`lg:`: `Layout.tsx` measures itself against
  `HEADER_ISLAND_MIN` (760, `contentRect`); a new header control collapses on the MEASURED width
  or not at all. The header spans the docked chat panel (`Layout.header-width.test.ts`).
- EVERY SURFACE TOKEN IS OPAQUE IN EVERY THEME (`live-contrast.test.ts`); floating surfaces paint
  `bg-surface`, never a translucent fill.
- An error gets a dismissible row beneath the header; key dismissal on the TEXT.
- MOTION IS A SPRING (`lib/motion.ts`, `SPRINGS.ui`/`.move`/`.sheet`); `springTo()` handles
  reduced motion, callers must not re-check. `project()` is exponential decay, locked by
  `lib/motion.test.ts`. Default `bounce: 0`.
- EVERY DRAG GOES THROUGH `hooks/usePointerDrag.ts`; a drag handle also needs `touch-none`.
- A GRABBER IS A PROMISE: draw no affordance the surface does not implement. `BottomSheet`
  dismisses on PROJECTED momentum; drags up are rubber-banded.
- `BottomSheet`: capped at `max-h-[calc(100dvh-env(safe-area-inset-top)-1rem)]`, grab strip and
  `header` PINNED, body scrolls; portal on `document.body`, opaque `bg-surface`, traps focus,
  Escape closes, `z-modal`. Dialogs belong on `z-modal` or above. `ActionSheet` uses it.
- `DropdownMenu` (and `OverflowMenu`) clamps to the viewport (`VIEWPORT_MARGIN`), flips, bounds
  height (`MIN_PANEL_HEIGHT`); on a coarse primary pointer it opens as a `BottomSheet`;
  close-on-scroll ignores moves under `SCROLL_CLOSE_PX`.
- Toasts (`components/Toast.tsx`) are `z-toast`, below `--header-height`; on a phone with chat
  open they stand on the tab bar. Chat notices are never toasts (`lib/chat-notice`). Close is an
  IconButton; finger swipe dismisses (`lib/swipe`); identical action-less toasts merge.
- MODALS TRAP FOCUS; NON-MODALS MUST NOT (`hooks/useFocusTrap.ts`): `role="dialog"` (or
  `alertdialog`), `aria-modal` and a name ON THE PANEL. The trap restores focus on unmount. A
  dialog that autofocuses a field uses a ref plus an effect declared AFTER the trap.
- NEVER `confirm()` / `alert()`: use `useConfirm()` from `contexts/confirm-context-value.ts`. The
  affirmative button NAMES THE ACTION, never "OK". Do not add a third `ConfirmDialog` or new
  usages of the existing two.
- Container queries go on the page's OWN root, NEVER on `<main>` or any ancestor of an in-place
  fixed layer (Rule A3); size with `@min-[N]:`.
- `100dvh`, never `100vh`.

## Verification

- `npx vitest run src/lib/style-contract.test.ts` -- the style rules above.
- `npx vitest run src/lib/style-ratchet.test.ts` -- the design-system ratchet; fails when a count
  rises or falls without the baseline lowered. Run
  `node scripts/dashboard/client/scripts/update-style-baseline.mjs` (or
  `update-style-baseline.mjs <its files...>`) and commit the baseline with the fix. Counting
  rules: `scripts/dashboard/client/scripts/style-scan.mjs`. Pre-commit gate 3 runs it scoped to
  staged files (`STYLE_RATCHET_FILES`).
- `npx vitest run src/lib/live-contrast.test.ts` -- theme contrast and opaque surfaces; a new or
  edited theme must pass it. `lib/theme-first-paint.test.ts` checks `index.html` against
  `lib/themes.ts`.
- `npx vitest run src/lib/motion.test.ts` -- locks the spring constants.
- The `apple-design-verify.mjs`, `apple-gesture-verify.mjs`, `ui-layout-gate.mjs` and
  `mobile-layout-gate.mjs` gates in the parent `../AGENTS.md` Verification section
  cover these surfaces; run the one that matches what you touched.
- `test/manual/mobile-layout-gate.mjs` after any shell or page-width change.

## Child DOX Index

No child AGENTS.md.

## Detail

Full text: `docs/architecture/dox/scripts-dashboard-client-src-components-ui.md`. Covers:
- Calm rules C1-C10 in full; P1 tokens; P2 primitive specs; `DENSE_HIT` rulings.
- Phone layout: gate G1-G8, header, hit-area mechanisms, WebKit traps, overflow fixes.
- Style contract incidents; header width; sheets, menus, toasts, focus, fonts.
