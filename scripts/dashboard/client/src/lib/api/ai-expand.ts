import { BASE, JSON_HEADERS, fetchJSON } from './base';

export type ExpandType =
  | 'persona'
  | 'task'
  | 'prd'
  | 'brief'
  | 'recurring-task'
  | 'agent-role'
  | 'suggest-archetypes'
  // Whole-council design: workflow + rounds + brief + panel from the question.
  | 'council-design';

export interface ExpandResult {
  result: Record<string, unknown>;
  model: string;
}

export const expandWithAi = (
  type: ExpandType,
  prompt: string,
  context?: Record<string, unknown>,
): Promise<ExpandResult> =>
  fetchJSON<ExpandResult>(`${BASE}/ai/expand`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ type, prompt, context }),
  });
