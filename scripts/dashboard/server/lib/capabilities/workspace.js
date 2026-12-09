/**
 * capabilities/workspace.js -- the 'workspace' chat capability: list the registered
 * workspaces (projects), register an EXISTING folder as one, and unregister one.
 *
 * Every action is a thin call to /api/workspaces (routes/system/workspaces.js) through
 * ctx.api; the route owns the refusals (drive root, already registered, folder missing --
 * `create` sends `mustExist: true` so a typo never makes a new folder). A workspace is named
 * by its HANDLE `workspace/<id>`, which `list` and `create` print.
 *
 * FILES ARE NEVER DELETED: `remove` only drops the registry entry (WorkspaceManager#remove).
 *
 * No action starts a job card, so the job adapter is the registry's minimum: `snapshot`
 * refuses and `watch` watches nothing.
 */

const handleOf = (id) => `workspace/${id}`;

export default {
  id: 'workspace',
  title: 'Workspace',
  description: 'List the workspaces (projects) registered in the app, create a workspace for an EXISTING '
    + 'folder, and unregister one. Files are never deleted.',

  actions: {
    list: {
      risk: 'read',
      params: { type: 'object', properties: {}, additionalProperties: false },
      summary: 'List the registered workspaces with their folders and handles.',
      run: async (params, ctx) => {
        const all = await ctx.api('GET', '/api/workspaces');
        if (!all.length) return { text: 'No workspaces.' };
        return { text: [`Workspaces: ${all.length}`, ...all.map((w) => `- ${w.name} | ${w.directory} [${handleOf(w.id)}]`)].join('\n') };
      },
    },

    create: {
      risk: 'write',
      params: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 80, description: 'Workspace name' },
          directory: { type: 'string', minLength: 1, description: 'Absolute path of an existing folder' },
        },
        required: ['name', 'directory'],
        additionalProperties: false,
      },
      summary: 'Register an existing folder as a workspace; refuses a missing folder, a drive root or a folder already registered.',
      run: async (params, ctx) => {
        const ws = await ctx.api('POST', '/api/workspaces', { name: params.name, directory: params.directory, mustExist: true });
        return { text: `Created ${handleOf(ws.id)} "${ws.name}" at ${ws.directory}.` };
      },
    },

    remove: {
      risk: 'write',
      params: {
        type: 'object',
        properties: {
          workspace: { type: 'string', minLength: 1, description: 'Workspace id, the last part of the handle workspace/<id>' },
        },
        required: ['workspace'],
        additionalProperties: false,
      },
      summary: 'Unregister a workspace from the app; only the registry entry goes, it never deletes the folder or any file.',
      run: async (params, ctx) => {
        await ctx.api('DELETE', `/api/workspaces/${encodeURIComponent(params.workspace)}`);
        return { text: `Removed ${handleOf(params.workspace)} from the app; its folder and files on disk are untouched.` };
      },
    },
  },

  job: {
    snapshot: async (id) => { throw new Error(`workspace actions start no jobs; there is no workspace job ${JSON.stringify(id)}`); },
    watch: () => [],
  },
};
