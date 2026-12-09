# Contributing

Thanks for looking. This is a personal project, so reviews may be slow. Small, focused changes are the easiest to accept.

## Rules

`AGENTS.md` holds the coding rules. It is written for both humans and coding agents. Read it before you change code. Folders have their own `AGENTS.md` with local detail: read the one that covers the files you touch.

Key points:
- Fail fast. No fallback code, no placeholders, no swallowed errors.
- Make the smallest change that does the job, in the existing style. Reuse existing code before you add new code.
- Write the test first (TDD): see it fail, then make it pass. Tests check behaviour at a public entry point, not internals.
- Delete text that your change makes false (docs and comments).
- IPv4 only: bind and dial `127.0.0.1`, not `localhost`.
- Use a throwaway data folder when you run anything that writes: set `EXSECAI_DATA_DIR` to a temp folder. Never point tests at data you care about.

## Running tests

Run only the tests for what you changed:

```bash
npm test -- test/<file>.test.js     # one or more named files
npm run test:changed                # tests covering files changed since HEAD
```

The full suite is large and includes browser runs. Use it only for broad refactors:

```bash
npm run test:all
```

Automation engine (strict TypeScript):

```bash
npm run typecheck:automation
npm run test:automation
```

Client:

```bash
cd scripts/dashboard/client
npx tsc -b
npx vite build
npx eslint .
```

The repository has a pre-commit hook in `githooks/`. Enable it with `git config core.hooksPath githooks`. Its gates are `test/app-map-coverage.test.js`, `test/no-new-sync-io.test.js` and `test/layer-boundaries.test.js`, run with `npx tsx --test`.

## Pull requests

- One change per pull request. Keep the diff small.
- Say what changed and how you checked it. Paste the test command and its result.
- Add or update a test for new behaviour and for each bug you fix.
- Do not commit secrets, personal data, or files from a data root.
- By contributing you agree that your work is licensed under Apache-2.0.

## Security problems

Do not open a public issue. See `SECURITY.md`.
