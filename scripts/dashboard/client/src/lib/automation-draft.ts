import { ApiError } from './api/base';
import type { AutomationDraft } from './api/automations.around';

/** The refusal to show: a 409 is a known state with its own sentence; anything else is the server's own words. */
export function draftErrorText(err: unknown): string {
  if (err instanceof ApiError && err.status === 409) return 'A draft is already running for this automation. Wait for it to finish.';
  return err instanceof Error ? err.message : String(err);
}

/** What creating an automation WITH a description produced, handed to the page that opens it. */
export interface NewAutomationOutcome {
  /** The model's candidate graph; the page loads it as an unsaved draft. */
  draft?: AutomationDraft;
  /** The automation exists but drafting failed: the reason, shown on the canvas. */
  draftError?: string;
}
