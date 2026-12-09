// Host runtime bridge for sandboxed widget code ("Space" cards). This is
// SECURITY-CRITICAL: untrusted widgets get zero host access, and all file
// methods are confined to the workspace directory via validateFilePath.
// Fail-fast, no silent fallback.

import fs from 'fs';
import path from 'path';

import { validateFilePath } from './path-security.js';

const MAX_WRITE_BYTES = 1024 * 1024;

function ok(id, result) {
  return { id, ok: true, result };
}

function fail(id, error) {
  return { id, ok: false, error };
}

function resolveInWorkspace(workspaceDir, relativePath) {
  return validateFilePath(workspaceDir, relativePath);
}

export function createRuntimeHost({ workspaceDir, memoryQuery, readState, writeState } = {}) {
  if (!workspaceDir) {
    throw new Error('createRuntimeHost requires workspaceDir');
  }

  async function handleTrusted(request) {
    const { id, method, params = {} } = request;

    switch (method) {
      case 'context.workspace': {
        return ok(id, { dir: workspaceDir, name: path.basename(workspaceDir) });
      }

      case 'files.read': {
        let absolute;
        try {
          ({ absolute } = resolveInWorkspace(workspaceDir, params.path));
        } catch {
          return fail(id, 'Path escapes the workspace');
        }
        const content = fs.readFileSync(absolute, 'utf8');
        return ok(id, { content });
      }

      case 'files.write': {
        let absolute;
        try {
          ({ absolute } = resolveInWorkspace(workspaceDir, params.path));
        } catch {
          return fail(id, 'Path escapes the workspace');
        }
        const content = params.content ?? '';
        if (Buffer.byteLength(content, 'utf8') > MAX_WRITE_BYTES) {
          return fail(id, 'Content exceeds the 1MB write limit');
        }
        fs.mkdirSync(path.dirname(absolute), { recursive: true });
        fs.writeFileSync(absolute, content, 'utf8');
        return ok(id, { bytesWritten: Buffer.byteLength(content, 'utf8') });
      }

      case 'files.list': {
        let absolute;
        try {
          ({ absolute } = resolveInWorkspace(workspaceDir, params.dir));
        } catch {
          return fail(id, 'Path escapes the workspace');
        }
        const entries = fs.readdirSync(absolute, { withFileTypes: true }).map((entry) => ({
          name: entry.name,
          isDirectory: entry.isDirectory(),
        }));
        return ok(id, { entries });
      }

      case 'memory.query': {
        if (typeof memoryQuery !== 'function') {
          return fail(id, 'memory is not configured for this host');
        }
        const result = await memoryQuery(params.q);
        return ok(id, result);
      }

      case 'state.get': {
        const { widget } = request._ctx;
        const result = typeof readState === 'function' ? readState(widget) : widget.state;
        return ok(id, result);
      }

      case 'state.set': {
        const { widget } = request._ctx;
        if (typeof writeState !== 'function') {
          return fail(id, 'state writer is not configured for this host');
        }
        writeState(widget, params.state);
        return ok(id, { saved: true });
      }

      default:
        return fail(id, `unknown method: ${method}`);
    }
  }

  async function handle(request, ctx = {}) {
    const { id } = request;
    const { trust, widget } = ctx;

    if (trust !== 'trusted') {
      return fail(id, 'Untrusted widgets cannot access the host');
    }

    return handleTrusted({ ...request, _ctx: { trust, widget } });
  }

  return { handle };
}
