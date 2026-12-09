import { test } from 'node:test';
import assert from 'node:assert';
import { DATA_DIRS } from '../scripts/core/ensure-workspace.js';
import { DATA_ITEMS } from '../scripts/migrate-data-root.js';

/**
 * Two lists name the data directories: the fresh-root seeder and the migrator.
 * They must agree, and they did not -- the migrator was missing UPLOADS,
 * CAPTURES and WORKFLOWS, so `--execute` left three directories behind while
 * printing a plan that looked complete.
 *
 * The seeder is the source of truth because a root it does not create is a root
 * the app crashes on. The migrator may carry EXTRA items the seeder does not
 * (workspaces, ssl, .env are user-supplied, never seeded), so this is a subset
 * check in one direction only.
 */
test('every seeded top-level data dir is also migrated', () => {
  const seeded = new Set(DATA_DIRS.map((d) => d.split('/')[0]));
  const migrated = new Set(DATA_ITEMS.map((i) => i.name));
  const missing = [...seeded].filter((name) => !migrated.has(name)).sort();
  assert.deepStrictEqual(
    missing,
    [],
    `migrate-data-root.js DATA_ITEMS is missing seeded dirs: ${missing.join(', ')}`
  );
});
