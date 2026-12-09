import { createContext } from 'react';
import type { ComposerScreenShare } from '../../hooks/useComposerScreenShare';

/**
 * The workspace's ONE live screen share.
 *
 * It lives beside the workspace agent socket rather than inside AgentLane for
 * the same reason that socket does: the surfaces (Threads | Agent | Terminal)
 * are mutually exclusive tabs, so a share owned by one of them would be torn
 * down by switching away and the person would have to re-pick their screen.
 * The provider sits ABOVE the surface switcher, so a share survives a toggle
 * and ends when the workspace route does -- which keeps the rule that a share
 * always has a visible owner.
 *
 * A separate context from the agent socket, deliberately: bolting it onto that
 * value would widen a type that a dozen call sites read for a concern it has
 * nothing to do with.
 */
export const WorkspaceScreenShareContext = createContext<ComposerScreenShare | null>(null);
