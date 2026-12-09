// Rich UI: a per-turn hint that makes a chat agent show visual blocks (`show_ui`) by
// default. It rides the turn text exactly as fast mode and the skill hint do, so the
// Fast toggle lands on the very next message. OFF in fast mode -- fast stays the
// fastest mode -- and OFF for a reader that cannot see a block (Telegram, WhatsApp).
// The `show_ui` description tells the model to call it ONLY when this block is in
// effect, so the block's absence is what keeps fast turns free of the extra step.

export const RICH_UI_BLOCK = `
--- RICH UI (active) ---
The user reads this reply in the dashboard, which draws visual blocks. Call show_ui by
default whenever the answer holds any of: three or more comparable items, figures or
totals, steps in order, a schedule or dates, options to choose between, or a status
overview. One block per answer is usually right. Skip it only for a short plain answer
(a sentence or two, a yes or no, a single fact). Your text reply must still stand on its
own in one or two sentences and must not repeat the block.
--- End Rich UI ---
`;

// The block, or '' when fast mode is on or the turn's reader cannot draw a block.
export function richUiBlockOrEmpty({ fast, canRender }) {
  return !fast && canRender ? RICH_UI_BLOCK : '';
}
