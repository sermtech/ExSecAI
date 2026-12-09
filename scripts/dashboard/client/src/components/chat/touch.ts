/**
 * Touch rules for the chat surfaces. Both come from `ui/touch.ts`, the one
 * definition; HOVER_REVEAL here adds an opacity fade because the chat's
 * hand-rolled controls carry no transition of their own.
 */
import { TOUCH_HIT, HOVER_REVEAL as UI_HOVER_REVEAL } from '../ui/touch';

export { TOUCH_HIT };

export const HOVER_REVEAL = `${UI_HOVER_REVEAL} transition-opacity`;
