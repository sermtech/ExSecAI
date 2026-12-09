import { describe, it, expect } from 'vitest';
import {
  FILE_DRAG_MIME, encodeFileDrag, decodeFileDrag, hasInternalFileDrag, hasOsFiles, absoluteDragPath,
  type FileDragPayload,
} from './dragPayload';

/**
 * jsdom's DataTransfer is not usable for this (setData/getData are not wired to
 * a real store and `types` does not reflect what was set), so the tests drive a
 * minimal fake with the two behaviours that matter:
 *  - `types` lists every format that has been set, plus 'Files' for an OS drag;
 *  - `getData` can be blocked, the way a real browser blocks it during dragover.
 */
class FakeDataTransfer {
  private store = new Map<string, string>();
  private osFiles: boolean;
  private getDataBlocked: boolean;
  getDataCalls = 0;

  constructor(opts: { osFiles?: boolean; blockGetData?: boolean } = {}) {
    this.osFiles = opts.osFiles === true;
    this.getDataBlocked = opts.blockGetData === true;
  }

  get types(): readonly string[] {
    return [...(this.osFiles ? ['Files'] : []), ...this.store.keys()];
  }

  setData(format: string, value: string): void {
    this.store.set(format, value);
  }

  getData(format: string): string {
    this.getDataCalls += 1;
    if (this.getDataBlocked) throw new Error('getData is blocked during dragover');
    // Matches the browser: an absent format reads back as the empty string.
    return this.store.get(format) ?? '';
  }
}

function makeDt(opts: { osFiles?: boolean; blockGetData?: boolean } = {}): {
  dt: DataTransfer; fake: FakeDataTransfer;
} {
  const fake = new FakeDataTransfer(opts);
  return { dt: fake as unknown as DataTransfer, fake };
}

const wsFile: FileDragPayload = {
  scope: 'workspace',
  workspaceId: 'ws-123',
  path: 'src/main.ts',
  name: 'main.ts',
  type: 'file',
};

const projectDir: FileDragPayload = {
  scope: 'project',
  path: 'TASKS/SELF',
  name: 'SELF',
  type: 'directory',
};

describe('encodeFileDrag / decodeFileDrag', () => {
  it('round-trips a workspace-scoped file', () => {
    const { dt } = makeDt();
    encodeFileDrag(dt, wsFile);
    expect(decodeFileDrag(dt)).toEqual(wsFile);
  });

  it('round-trips a project-scoped directory with no workspaceId', () => {
    const { dt } = makeDt();
    encodeFileDrag(dt, projectDir);
    const decoded = decodeFileDrag(dt);
    expect(decoded).toEqual(projectDir);
    expect(decoded?.workspaceId).toBeUndefined();
  });

  it('sets text/plain to the path so plain text fields and external apps work', () => {
    const { dt } = makeDt();
    encodeFileDrag(dt, wsFile);
    expect(dt.getData('text/plain')).toBe('src/main.ts');
  });

  it('writes the payload JSON under the custom mime', () => {
    const { dt } = makeDt();
    encodeFileDrag(dt, projectDir);
    expect(JSON.parse(dt.getData(FILE_DRAG_MIME))).toEqual(projectDir);
  });
});

describe('decodeFileDrag rejects anything that is not one of our drags', () => {
  it('returns null when the custom mime is absent', () => {
    const { dt } = makeDt({ osFiles: true });
    dt.setData('text/plain', 'src/main.ts');
    expect(decodeFileDrag(dt)).toBeNull();
  });

  it('returns null for malformed JSON instead of throwing', () => {
    const { dt } = makeDt();
    dt.setData(FILE_DRAG_MIME, '{not json');
    expect(() => decodeFileDrag(dt)).not.toThrow();
    expect(decodeFileDrag(dt)).toBeNull();
  });

  it('returns null for valid JSON that is not an object', () => {
    const { dt } = makeDt();
    dt.setData(FILE_DRAG_MIME, '"just a string"');
    expect(decodeFileDrag(dt)).toBeNull();
  });

  it('returns null when path is missing', () => {
    const { dt } = makeDt();
    dt.setData(FILE_DRAG_MIME, JSON.stringify({ scope: 'workspace', workspaceId: 'ws-1', name: 'main.ts', type: 'file' }));
    expect(decodeFileDrag(dt)).toBeNull();
  });

  it('returns null when path is present but not a non-empty string', () => {
    const { dt } = makeDt();
    dt.setData(FILE_DRAG_MIME, JSON.stringify({ ...wsFile, path: '' }));
    expect(decodeFileDrag(dt)).toBeNull();
    const b = makeDt();
    b.dt.setData(FILE_DRAG_MIME, JSON.stringify({ ...wsFile, path: 42 }));
    expect(decodeFileDrag(b.dt)).toBeNull();
  });

  it('returns null when name is missing', () => {
    const { dt } = makeDt();
    dt.setData(FILE_DRAG_MIME, JSON.stringify({ scope: 'project', path: 'a/b.md', type: 'file' }));
    expect(decodeFileDrag(dt)).toBeNull();
  });

  it('returns null when type is not file or directory', () => {
    const { dt } = makeDt();
    dt.setData(FILE_DRAG_MIME, JSON.stringify({ ...wsFile, type: 'symlink' }));
    expect(decodeFileDrag(dt)).toBeNull();
  });

  it('returns null when scope is not workspace or project', () => {
    const { dt } = makeDt();
    dt.setData(FILE_DRAG_MIME, JSON.stringify({ ...wsFile, scope: 'ralph' }));
    expect(decodeFileDrag(dt)).toBeNull();
  });

  it('returns null when workspaceId is present but not a string', () => {
    const { dt } = makeDt();
    dt.setData(FILE_DRAG_MIME, JSON.stringify({ ...wsFile, workspaceId: 7 }));
    expect(decodeFileDrag(dt)).toBeNull();
  });
});

describe('hasInternalFileDrag', () => {
  it('is true from dt.types alone, without reading getData', () => {
    const { dt, fake } = makeDt({ blockGetData: true });
    dt.setData(FILE_DRAG_MIME, JSON.stringify(wsFile));
    expect(hasInternalFileDrag(dt)).toBe(true);
    expect(fake.getDataCalls).toBe(0);
  });

  it('is false when only text/plain is set', () => {
    const { dt } = makeDt();
    dt.setData('text/plain', 'src/main.ts');
    expect(hasInternalFileDrag(dt)).toBe(false);
  });

  it('is false for a bare OS file drag', () => {
    const { dt } = makeDt({ osFiles: true });
    expect(hasInternalFileDrag(dt)).toBe(false);
  });
});

describe('hasOsFiles', () => {
  it('is true when dt.types includes Files, matching DropZone', () => {
    const { dt } = makeDt({ osFiles: true });
    expect(hasOsFiles(dt)).toBe(true);
  });

  it('is false when nothing is set', () => {
    const { dt } = makeDt();
    expect(hasOsFiles(dt)).toBe(false);
  });

  it('reads types only, so it works during dragover', () => {
    const { dt, fake } = makeDt({ osFiles: true, blockGetData: true });
    expect(hasOsFiles(dt)).toBe(true);
    expect(fake.getDataCalls).toBe(0);
  });
});

describe('the two drag kinds do not shadow each other', () => {
  it('an internal drag is not reported as an OS file drag', () => {
    const { dt } = makeDt();
    encodeFileDrag(dt, wsFile);
    expect(hasInternalFileDrag(dt)).toBe(true);
    expect(hasOsFiles(dt)).toBe(false);
  });

  it('an OS file drag is not reported as an internal drag', () => {
    const { dt } = makeDt({ osFiles: true });
    dt.setData('text/plain', 'C:/tmp/notes.pdf');
    expect(hasOsFiles(dt)).toBe(true);
    expect(hasInternalFileDrag(dt)).toBe(false);
    expect(decodeFileDrag(dt)).toBeNull();
  });
});

/**
 * A workspace tree knows its folder on disk, so its drags carry the ABSOLUTE
 * path too. A terminal types that one: a shell opened in a subfolder ("Open
 * terminal here") would resolve a project-relative path against the wrong
 * folder (docs/plans/2026-10-14-workspace-explorer-and-terminal-rows-spec.md).
 */
describe('absolutePath', () => {
  it('round-trips beside the relative path', () => {
    const { dt } = makeDt();
    const p: FileDragPayload = { ...wsFile, absolutePath: 'E:\\PROJECTS\\app\\src\\main.ts' };
    encodeFileDrag(dt, p);
    expect(decodeFileDrag(dt)).toEqual(p);
  });

  it('is absent from a payload that was encoded without it', () => {
    const { dt } = makeDt();
    encodeFileDrag(dt, wsFile);
    expect(decodeFileDrag(dt)).not.toHaveProperty('absolutePath');
  });

  it('rejects a payload whose absolutePath is not a non-empty string', () => {
    for (const bad of [42, '', null]) {
      const { dt } = makeDt();
      dt.setData(FILE_DRAG_MIME, JSON.stringify({ ...wsFile, absolutePath: bad }));
      expect(decodeFileDrag(dt)).toBeNull();
    }
  });
});

describe('absoluteDragPath', () => {
  it('joins with the root\'s own separator', () => {
    expect(absoluteDragPath('E:\\PROJECTS\\app', 'src/app.ts')).toBe('E:\\PROJECTS\\app\\src\\app.ts');
    expect(absoluteDragPath('E:/avai', 'src/app.ts')).toBe('E:/avai/src/app.ts');
    expect(absoluteDragPath('/home/me/avai', 'a/b')).toBe('/home/me/avai/a/b');
  });

  it('never doubles a trailing separator on the root', () => {
    expect(absoluteDragPath('C:\\', 'x.md')).toBe('C:\\x.md');
    expect(absoluteDragPath('/srv/avai/', 'x.md')).toBe('/srv/avai/x.md');
  });
});
