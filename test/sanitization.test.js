import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { execSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

// Patterns that must NEVER appear in tracked files.
// Add your own sensitive patterns here.
// Split with join to avoid this file matching its own grep.
const FORBIDDEN_PATTERNS = [
  // Example: personal API key fragments, phone numbers, addresses, etc.
  // ['sk-nano-', 'your-key-prefix'].join(''),
  // ['your-phone-', 'number'].join(''),
];

// Files that legitimately contain patterns (sanitization guards)
const EXCLUDED_FILES = [
  'test/sanitization.test.js',
];

describe('Sanitization -- no personal data in tracked files', () => {
  for (const pattern of FORBIDDEN_PATTERNS) {
    it(`should not contain "${pattern}" in any tracked file`, () => {
      let output = '';
      try {
        const excludeArgs = EXCLUDED_FILES
          .map(f => `":!${f}"`)
          .join(' ');
        output = execSync(
          `git grep -i --count "${pattern}" -- . ${excludeArgs}`,
          { cwd: ROOT, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }
        );
      } catch (err) {
        // git grep exits 1 when no matches found -- that is the expected case
        if (err.status === 1) {
          return; // PASS: pattern not found
        }
        throw err;
      }
      // If we get here, git grep found matches (exit code 0)
      assert.fail(
        `Found forbidden pattern "${pattern}" in tracked files:\n${output}`
      );
    });
  }

  it('should have at least a placeholder test (no patterns configured = pass)', () => {
    assert.ok(true, 'Sanitization test framework is functional');
  });
});
