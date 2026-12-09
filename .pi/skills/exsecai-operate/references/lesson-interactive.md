# Interactive & teaching-rich lessons (widgets, games, 3D, video, age-appropriate)

How to add engaging, interactive, age-appropriate teaching elements to a Lessons
lesson: quizzes, flashcards, drag-drop games, animations for children, Three.js /
WebGL scenes, live simulations, videos, and host-connected widgets. Read
`references/sections.md` first for the plain course/lesson/block CRUD; THIS file is
the interactive layer on top of it. `LB=$B/workspaces/<id>/lessons` throughout
(`B=http://127.0.0.1:3001/api`).

## The one rule that catches everyone

**AI `/generate` cannot emit interactive content.** The generator
(`scripts/dashboard/server/lib/lesson-generator.js`) is hard-coded to REFUSE
`widget` and `embed` blocks -- it only produces paragraph / heading / callout /
list / keyterms / image / video / quiz / flashcard. So:

- Want a Three.js planet, an animation, a game, a calculator, a custom quiz UI?
  You MUST add a `widget` (or `embed`) block via `POST $LB/lessons/<lid>/blocks`.
  It is deterministic and free -- no agent, no tokens.
- Want prose + a standard quiz + flashcards drafted fast? Use `/generate` (SSE).
- Want a conversational tweak to an existing block? Drive the workspace agent
  (grounded at the lesson JSON -- see `references/sections.md`).

## Pictures that actually render (image block, viewer-reachable src)

An `image` block renders a plain, inline `<img src>` in the reading column
(`LessonBlocks.tsx`) -- NOT in an iframe -- and its `src` has NO size cap
(`lesson-blocks.js` validates image only as "fields must be strings"; the 100KB
cap is widget/embed html/css only). Two things bite:

- **Make a picture an `image` block, not an `<img>` inside a `widget`.** Widgets
  render in a sandboxed iframe (they do not strip img, but they are the heavier,
  wrong tool for a static picture); an `image` block is inline and selectable.
- **The `src` must load in the VIEWER'S browser, not just your server.** An
  external hotlink can render blank even when it returns HTTP 200 to `curl` /
  server-side fetch. Verified: a viewer's real Chrome silently failed to load
  `upload.wikimedia.org` and `raw.githubusercontent.com` (plain network error, no
  CSP event) while Google/gstatic and `data:` URIs loaded. Prefer a self-contained
  base64 `data:` URI (no size cap) or an app-hosted/uploaded asset over any
  third-party hotlink. (Wikimedia also serves only whitelisted thumbnail widths --
  500px worked; 512/640/800/1024 returned HTTP 400.)

Fetch -> base64 -> POST image block recipe: `references/recipes.md` #5.

## Authoring paths at a glance

| Teaching goal | Block kind | How to author |
|---|---|---|
| Explain / define / list | paragraph, heading, callout, keyterms, list | `/generate` or POST |
| Standard assessment | quiz (>=2 options, `correct?`), flashcard | `/generate` or POST |
| Picture / uploaded video file | image (`src`), video (`src` = mp4/webm) | POST -- `src` must be viewer-reachable; prefer `data:` URI or app-hosted, not an external hotlink (see "Pictures that actually render") |
| External page or YouTube | embed (`url`) | POST (never `/generate`) |
| Animation, game, 3D, simulation, custom quiz/flashcard UI, calculator | widget (inline html/css/js) | POST (never `/generate`) |
| Widget that saves progress or reads workspace files | widget `trust:"trusted"` | POST + host bridge |

## Block decision tree

- Just text -> `paragraph` (body), `heading` (level 2/3), `callout` (label + text, for TL;DR / tips / warnings).
- Vocabulary -> `keyterms` (`terms:[{term,def}]`). Steps / bullets -> `list` (`ordered?`).
- One-question check -> `quiz`. One front/back recall card -> `flashcard`.
- Need per-option explanations, a scored multi-question set, or a flip-deck? That is
  richer than the native blocks -> use a `widget` (see gallery `quiz-feedback-widget`, `flashcard-deck`).
- A file you host (mp4) -> `video`. A YouTube/Vimeo player or any external site -> `embed` with `url`.
- Anything that moves, responds, computes, or renders 3D -> `widget`.

## Trust & sandbox model (read before writing a widget)

Source of truth: `scripts/dashboard/client/src/lib/sandbox/widgetSrcdoc.ts` +
`scripts/dashboard/server/lib/lesson-blocks.js` (`resolveTrust`). A widget/embed
renders in an iframe. Two modes:

- **`trust:"untrusted"`** -> iframe `sandbox="allow-scripts"`, opaque origin.
  External CDN scripts (three.js, etc.) and WebGL/Canvas STILL load and run; the
  widget just cannot touch the host (no `window.exsecai`). **This is the correct,
  safe default for every visual / game / animation / 3D widget.** Verified: CDN
  three.js draws WebGL fine here.
- **`trust:"trusted"`** -> NO sandbox attribute + a `window.exsecai` bridge is
  injected. The widget can call back into the dashboard (read/write workspace
  files, query memory, persist its own state). Use ONLY when the widget genuinely
  needs to persist or read data. The server re-checks trust on every bridge call.

**GOTCHA (security): if you OMIT `trust`, the block defaults to `trusted`**
(`resolveTrust` returns `'trusted'`). Always set `trust` explicitly. For anything
you did not hand-audit (AI-written, copied, or from an untrusted source), set
`"trust":"untrusted"`.

Size caps enforced on write: `html` <=100KB, `css` <=100KB, `js` <=200KB (load big
libraries from a CDN via a `<script src>` in the `html` field -- a plain
parser-blocking script tag runs before your inline `js`, so the global is ready).

CSP caveat: inline srcdoc widgets are not bound by the parent page CSP, but a
locked-down deployment could add `frame-src`/`script-src` headers. If a CDN widget
renders blank, that is the first thing to check -- swap to a different CDN origin or
inline the library (subject to the 200KB `js` cap).

## The window.exsecai bridge (trusted widgets only)

Injected preamble exposes ONE call, promise-based:
`window.exsecai.call(method, params) -> Promise<result>`. Server host:
`scripts/dashboard/server/lib/sandbox-runtime.js`. Methods:

| method | params | returns |
|---|---|---|
| `context.workspace` | -- | `{ dir, name }` |
| `files.read` | `{ path }` (workspace-relative) | `{ content }` |
| `files.write` | `{ path, content }` (<=1MB) | `{ bytesWritten }` |
| `files.list` | `{ dir }` | `{ entries:[{name,isDirectory}] }` |
| `memory.query` | `{ q }` | memory search result |
| `state.get` | -- | this block's persisted `state` object |
| `state.set` | `{ state }` | `{ saved:true }` (writes into the block's `state` field on disk) |

Paths are guarded to the workspace (traversal is rejected). Untrusted widgets that
call `window.exsecai` get `undefined` -- always feature-detect
(`if (window.exsecai && window.exsecai.call) { ... }`) and degrade gracefully.

## Age-group design guide

Pick visuals, interaction, and pacing to the learner. Always honor
`prefers-reduced-motion` and keep tap targets large.

- **Early childhood (3-6):** one action at a time, huge bright buttons, immediate
  playful feedback, counting/matching/tap-to-reveal, minimal text, optional audio.
  Templates: `kids-counting-animation`. Motion is welcome but must be reduced-motion aware.
- **Kids (7-11):** short games with a score, drag-drop, simple simulations, cartoon
  visuals, quick wins. Templates: `drag-drop-match`, `kids-counting-animation`, `flashcard-deck`.
- **Teens (12-17):** interactive models, "change a variable, watch the outcome",
  data/charts, 3D, per-option quiz feedback. Templates: `slider-sim-chart`,
  `threejs-solar-system`, `quiz-feedback-widget`, `drag-drop-match`.
- **Adults:** dense but clean, calculators, real data, references, spaced-recall
  decks, trusted widgets that persist progress. Templates: `calculator-state-trusted`,
  `data-file-chart-trusted`, `slider-sim-chart`, `flashcard-deck`, `quiz-feedback-widget`.
- **Accessibility (all bands):** sufficient contrast, min ~16px body text (larger for
  kids), keyboard operability (the gallery games support tap AND keyboard), `aria-live`
  for score/feedback, and a reduced-motion path.

## Learning-science levers (which block enacts each)

- **Retrieval practice** (testing beats re-reading): `quiz`, `flashcard`,
  `flashcard-deck`, `quiz-feedback-widget`, `drag-drop-match`.
- **Immediate feedback** (correct + WHY): `quiz-feedback-widget` (per-option
  explanations) beats a bare right/wrong.
- **Spacing / interleaving:** sequence recall blocks across a course, not all in one lesson.
- **Dual coding** (words + visuals): pair a `paragraph`/`keyterms` with a `widget`
  model or `image`/`video`.
- **Worked examples then practice:** `callout`/`list` walk-through, then a `widget` sim or a `quiz`.
- **Manage cognitive load:** one idea per block; a lesson is a vertical sequence, not a wall.

Deeper pedagogy: the `/teach-pro` skill (learning design). Effective recall cards
(atomic, cloze, minimum-information): the `/flashcards` skill. Both inform WHAT to
put in these blocks; the blocks here are the delivery vehicle.

## Gallery (browser-verified templates)

Ready-to-POST block JSON lives in `.pi/skills/exsecai-operate/templates/lessons/`.
Each file is a raw block; wrap it as `{"block": <file>}` to POST. Helper:

```bash
LID=<lessonId>; T=.pi/skills/exsecai-operate/templates/lessons
add(){ curl -s -X POST $LB/lessons/$LID/blocks -H 'content-type: application/json' \
  -d "$(jq -c '{block: .}' "$T/$1.json")"; }   # e.g.  add threejs-planet
```
Each returns the persisted block (with its `id`) on `201`; a bad block -> `422 {reason}`.

| Template | Kind / trust | Age band | What it does |
|---|---|---|---|
| `threejs-planet` | widget / untrusted | teens+ | Rotating procedurally-textured planet + starfield (CDN three.js, WebGL) |
| `threejs-solar-system` | widget / untrusted | teens+ | Sun + 4 orbiting planets with orbit rings |
| `kids-counting-animation` | widget / untrusted | 3-8 | Tap-to-count garden, big targets, bounce + cheer, reduced-motion aware |
| `drag-drop-match` | widget / untrusted | all | Match term->clue by drag, tap, OR keyboard; live score |
| `slider-sim-chart` | widget / untrusted | teens+ | Sliders drive a live compound-growth canvas chart |
| `flashcard-deck` | widget / untrusted | all | Multi-card 3D-flip deck with next/prev/shuffle (beyond native single flashcard) |
| `flashcard-deck-typed` | widget / untrusted | all | Flip deck supporting three card types in one array: `term`, `cloze` (blank near end), and `image` (data-URI diagram + prompt). Type badge + source line. Use this over `flashcard-deck` for study decks -- see `study-card-design.md` |
| `quiz-feedback-widget` | widget / untrusted | all | Quiz with per-option explanations + running score (beyond native quiz) |
| `quiz-active-recall` | widget / untrusted | all | Recall-first: question (optional type box) -> reveal answer + why. No option cueing, so it forces true retrieval |
| `quiz-spaced-review` | widget / untrusted | all | Self-graded Leitner within a session: reveal -> Got it / Almost / Missed; missed cards re-queue until all mastered. The strongest single study widget |
| `calculator-state-trusted` | widget / **trusted** | adults | Calculator that PERSISTS inputs via `state.set`/`state.get` |
| `data-file-chart-trusted` | widget / **trusted** | adults | Reads a workspace CSV via `files.read` and charts it |
| `youtube-embed` | embed / untrusted | all | YouTube player (native `video` block is mp4 files only) |

**Verify any widget POST:** `curl -s "$LB/lessons/$LID" | jq '.blocks[-1].kind'`
(the new kind) then open the Lessons page for that workspace -- the block renders in
the reading column (untrusted shows a "sandboxed" chip).

### Setup for the two trusted templates

- `data-file-chart-trusted` reads `data/enrollment.csv` (workspace-relative, so the
  real file is `<ws>/data/enrollment.csv` -- NOT under `.exsecai/`). Create it first
  with rows `month,students` / `Jan,120` / ... (verified: `files.read` resolves the
  widget's default path `data/enrollment.csv` to that location).
- `calculator-state-trusted` needs no setup; it persists into its own block `state`.
- Both degrade with a visible message if opened without a live host bridge (e.g. the
  standalone Present view) -- that is expected, not a failure.

### YouTube / video specifics

- `video` block = HTML5 `<video src>` -> point `src` at an mp4/webm FILE only.
- YouTube/Vimeo = `embed` with `url:"https://www.youtube.com/embed/<id>"` (the
  `/embed/` form, not `/watch?v=`). A url embed renders as a direct iframe.

## Gotchas

- Omitted `trust` -> trusted. Set it explicitly (untrusted for anything not audited).
- `/generate` silently drops any widget/embed it is asked for -- add those via POST.
- Load libraries from a CDN in the `html` field (parser-blocking `<script src>`), not
  by inlining (200KB `js` cap). Keep your own `js` small.
- Trusted widgets must feature-detect `window.exsecai`; never assume the bridge.
- These templates are STARTERS -- edit the data arrays (CARDS, QUESTIONS, PAIRS, the
  planet texture, the CSV path) to your topic before POSTing.
- For flashcard/quiz decks, formulate the CARDS/QUESTIONS per `study-card-design.md`
  (atomic, recall-not-recognition, fix interference, blank near the end). A weak deck
  is weak no matter how nice the widget.
