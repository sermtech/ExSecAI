import { describe, it, expect } from 'vitest';
import {
  PROJECT_UPLOAD_DIR,
  resolveUploadDir,
  buildFileReference,
  appendReference,
  isInlineImageType,
  partitionDroppedFiles,
  dragScopeRefusal,
  admitInlineAttachments,
  MAX_INLINE_ATTACHMENTS,
  MAX_INLINE_FILE_BYTES,
  type ComposerScope,
} from './composer-drop';
import type { FileDragPayload } from '../components/files/dragPayload';

const workspaceScope: ComposerScope = { kind: 'workspace', workspaceId: 'ws-1' };
const projectScope: ComposerScope = { kind: 'project' };

function fakeFile(name: string, type: string): File {
  return new File(['x'], name, { type });
}

describe('resolveUploadDir', () => {
  it('sends a workspace composer to the folder selected in the rail', () => {
    expect(resolveUploadDir(workspaceScope, 'data')).toBe('data');
    expect(resolveUploadDir(workspaceScope, 'docs/specs')).toBe('docs/specs');
  });

  it('falls back to the workspace root when no folder is selected', () => {
    expect(resolveUploadDir(workspaceScope, '')).toBe('');
    expect(resolveUploadDir(workspaceScope, undefined)).toBe('');
    // Whitespace is not a folder.
    expect(resolveUploadDir(workspaceScope, '   ')).toBe('');
  });

  it('sends a project composer to UPLOADS, whatever a rail elsewhere has selected', () => {
    expect(resolveUploadDir(projectScope, undefined)).toBe(PROJECT_UPLOAD_DIR);
    expect(resolveUploadDir(projectScope, 'data')).toBe(PROJECT_UPLOAD_DIR);
    expect(PROJECT_UPLOAD_DIR).toBe('UPLOADS');
  });
});

describe('buildFileReference', () => {
  it('is the plain relative path -- the same text the drag puts on text/plain', () => {
    expect(buildFileReference(['src/main.ts'])).toBe('src/main.ts');
  });

  it('joins several saved paths with a single space', () => {
    expect(buildFileReference(['data/a.csv', 'data/b.csv'])).toBe('data/a.csv data/b.csv');
  });

  // Fail fast: an empty list means the server reported saving nothing, and
  // inserting an empty reference would hide that.
  it('throws when there is nothing to reference', () => {
    expect(() => buildFileReference([])).toThrow(/no file/i);
  });
});

describe('appendReference', () => {
  it('never replaces what the user already typed', () => {
    expect(appendReference('please summarise this', 'data/report.pdf'))
      .toBe('please summarise this data/report.pdf');
  });

  it('is the reference alone when the composer is empty', () => {
    expect(appendReference('', 'data/report.pdf')).toBe('data/report.pdf');
  });

  it('does not double the separator when the text already ends in whitespace', () => {
    expect(appendReference('look at ', 'a.md')).toBe('look at a.md');
    expect(appendReference('look at\n', 'a.md')).toBe('look at\na.md');
  });
});

describe('isInlineImageType', () => {
  it('accepts the four types the inline vision path can encode', () => {
    for (const t of ['image/png', 'image/jpeg', 'image/gif', 'image/webp']) {
      expect(isInlineImageType(t)).toBe(true);
    }
  });

  it('rejects everything else, including other image types', () => {
    expect(isInlineImageType('image/svg+xml')).toBe(false);
    expect(isInlineImageType('application/pdf')).toBe(false);
    expect(isInlineImageType('')).toBe(false);
  });
});

/**
 * The inline path's two limits exist for a real reason (Pi SDK payload size),
 * so they stay. What changes is that a file they turn away is now named, with a
 * reason, instead of being `console.warn`ed and dropped.
 */
describe('admitInlineAttachments', () => {
  const anything = () => true;

  function sized(name: string, megabytes: number): File {
    const file = fakeFile(name, 'image/png');
    Object.defineProperty(file, 'size', { value: megabytes * 1024 * 1024 });
    return file;
  }

  it('accepts what fits and refuses nothing', () => {
    const files = [fakeFile('a.md', 'text/plain'), fakeFile('b.md', 'text/plain')];
    expect(admitInlineAttachments(0, files, anything)).toEqual({ accepted: files, refusals: [] });
  });

  it('names an oversize file and says the limit, rather than skipping it silently', () => {
    const big = sized('shot.png', 12);
    const { accepted, refusals } = admitInlineAttachments(0, [big], anything);

    expect(accepted).toEqual([]);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toContain('shot.png');
    expect(refusals[0]).toContain('12MB');
    expect(refusals[0]).toContain('10MB');
  });

  it('keeps the limit exactly where it was', () => {
    expect(MAX_INLINE_FILE_BYTES).toBe(10 * 1024 * 1024);
    expect(MAX_INLINE_ATTACHMENTS).toBe(5);
    // The boundary itself is allowed; only "over" is refused.
    expect(admitInlineAttachments(0, [sized('edge.png', 10)], anything).refusals).toEqual([]);
  });

  it('names every file the count limit turns away, in one message', () => {
    const files = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n) => fakeFile(`${n}.md`, 'text/plain'));
    const { accepted, refusals } = admitInlineAttachments(0, files, anything);

    expect(accepted).toHaveLength(MAX_INLINE_ATTACHMENTS);
    expect(refusals).toEqual([expect.stringContaining('f.md, g.md')]);
  });

  it('counts the attachments already held', () => {
    const { accepted, refusals } = admitInlineAttachments(5, [fakeFile('late.md', 'text/plain')], anything);
    expect(accepted).toEqual([]);
    expect(refusals[0]).toContain('late.md');
  });

  it('names a type the inline path cannot carry', () => {
    const { accepted, refusals } = admitInlineAttachments(0, [fakeFile('archive.zip', 'application/zip')], () => false);
    expect(accepted).toEqual([]);
    expect(refusals[0]).toContain('archive.zip');
    expect(refusals[0]).toContain('application/zip');
  });

  it('says "unknown type" rather than leaving a blank pair of brackets', () => {
    const { refusals } = admitInlineAttachments(0, [fakeFile('mystery', '')], () => false);
    expect(refusals[0]).toContain('unknown type');
  });
});

describe('partitionDroppedFiles', () => {
  const zip = fakeFile('archive.zip', 'application/zip');
  const docx = fakeFile('brief.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  const png = fakeFile('shot.png', 'image/png');

  // B4: the save path takes EVERY type. The old inline-only path skipped these
  // with a console.warn and no user-visible feedback.
  it('uploads every file, whatever its type', () => {
    const { toUpload } = partitionDroppedFiles([zip, docx, png]);
    expect(toUpload).toEqual([zip, docx, png]);
  });

  // B5: an image is saved AND still shown to the model.
  it('additionally routes images to the inline vision path', () => {
    const { toInline } = partitionDroppedFiles([zip, docx, png]);
    expect(toInline).toEqual([png]);
  });

  it('inlines nothing when no image was dropped', () => {
    expect(partitionDroppedFiles([zip]).toInline).toEqual([]);
  });

  it('handles an empty drop without inventing work', () => {
    expect(partitionDroppedFiles([])).toEqual({ toUpload: [], toInline: [] });
  });
});

describe('dragScopeRefusal', () => {
  const wsFile: FileDragPayload = {
    scope: 'workspace', workspaceId: 'ws-1', path: 'src/main.ts', name: 'main.ts', type: 'file',
  };
  const otherWsFile: FileDragPayload = { ...wsFile, workspaceId: 'ws-2' };
  const projectFile: FileDragPayload = {
    scope: 'project', path: 'TASKS/SELF/heartbeat.md', name: 'heartbeat.md', type: 'file',
  };

  it('accepts a row from this very workspace', () => {
    expect(dragScopeRefusal(wsFile, workspaceScope)).toBeNull();
  });

  it('accepts a directory row too -- its path is just as referenceable', () => {
    expect(dragScopeRefusal({ ...wsFile, type: 'directory', path: 'src' }, workspaceScope)).toBeNull();
  });

  it('accepts a project row on the project composer', () => {
    expect(dragScopeRefusal(projectFile, projectScope)).toBeNull();
  });

  // The refusal exists because the path would not resolve: the agent's cwd is
  // the workspace root, so a project-relative path names a file that is not there.
  it('refuses a project row dropped on a workspace composer, and says why', () => {
    const refusal = dragScopeRefusal(projectFile, workspaceScope);
    expect(refusal).toMatch(/project file browser/i);
    expect(refusal).toContain('TASKS/SELF/heartbeat.md');
  });

  it('refuses a row from a different workspace', () => {
    const refusal = dragScopeRefusal(otherWsFile, workspaceScope);
    expect(refusal).toMatch(/different workspace/i);
  });

  it('refuses a workspace row dropped on the main chat', () => {
    expect(dragScopeRefusal(wsFile, projectScope)).toMatch(/workspace/i);
  });

  it('refuses everything when the composer has no scope at all', () => {
    expect(dragScopeRefusal(wsFile, null)).toMatch(/not bound to a workspace/i);
  });
});
