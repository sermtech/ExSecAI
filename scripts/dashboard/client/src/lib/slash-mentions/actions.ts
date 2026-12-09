import type { ItemAction } from './registry';

export interface DropdownActionResult {
  newInput: string;
  newCursor: number;
}

/**
 * Resolves a dropdown item action into text-manipulation values.
 * Returns null for 'send_ws' actions (caller handles WS dispatch).
 */
export function resolveDropdownAction(
  action: ItemAction,
  input: string,
  cursor: number,
  triggerStart: number,
): DropdownActionResult | null {
  switch (action.type) {
    case 'insert_text':
      return { newInput: action.text, newCursor: action.text.length };
    case 'needs_arg':
      return { newInput: `/${action.commandName} `, newCursor: action.commandName.length + 2 };
    case 'insert_token': {
      const before = input.slice(0, triggerStart);
      const after = input.slice(cursor);
      const newInput = before + action.token + after;
      return { newInput, newCursor: before.length + action.token.length };
    }
    case 'send_ws':
      return null;
  }
}
