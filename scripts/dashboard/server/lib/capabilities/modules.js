/**
 * The registered capabilities -- the ONE list (docs/plans/2026-09-28-chat-capabilities.md).
 * The registry (index.js), the agent tools (tools.js) and the /api/capabilities listing
 * all read this array; adding a capability is one module plus one line here.
 */
import council from './council.js';
import prompt from './prompt.js';
import task from './task.js';
import ralph from './ralph.js';
import workflow from './workflow.js';
import recording from './recording.js';
import liveAssist from './live-assist.js';
import fleet from './fleet.js';
import thread from './thread.js';
import workspace from './workspace.js';
import terminal from './terminal.js';
import room from './room.js';

export const CAPABILITY_MODULES = Object.freeze([council, prompt, task, ralph, workflow, recording, liveAssist, fleet, thread, workspace, terminal, room]);
