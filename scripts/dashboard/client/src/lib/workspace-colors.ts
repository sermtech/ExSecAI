/**
 * The colours a workspace can be given (CreateWorkspaceDialog's swatches). The chat
 * navigator tints each project's header band with the saved one, and
 * lib/live-contrast.test.ts holds the band's text to 4.5:1 on every one of them --
 * so a colour added here is checked on all 32 themes before it can ship.
 */
export const PRESET_COLORS = [
  '#3b82f6', '#8b5cf6', '#ec4899', '#ef4444',
  '#f59e0b', '#10b981', '#06b6d4', '#6366f1',
];
