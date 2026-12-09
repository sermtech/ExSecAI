import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';

const filePath = path.join(process.cwd(), 'scripts', 'dashboard', 'client', 'src', 'pages', 'FilesPage.tsx');

describe('FilesPage mobile download UI', () => {
  it('renders a mobile download action when a file is active', () => {
    const source = fs.readFileSync(filePath, 'utf8');
    assert.match(source, /aria-label="Download active file"/);
    assert.match(source, /\/api\/files\/download\?path=\$\{encodeURIComponent\(openFilesState\.activeFilePath\)\}/);
  });
});
