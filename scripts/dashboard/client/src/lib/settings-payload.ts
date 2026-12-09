/**
 * Settings keys that are OWNED by live controls outside the Settings page
 * blocks and must never ride along on a block's save:
 *
 * - chat_model_override: managed exclusively by the chat panel model picker.
 * - fast_mode_enabled:   managed exclusively by the top-bar Fast toggle
 *   (useFastMode) and the Settings page FeatureToggle, both of which persist
 *   immediately via their own PUT.
 *
 * A block that saved a stale snapshot of one of these would silently revert it
 * (the "Fast button is not persistent" bug). Each Settings block now saves only
 * its own slice, and `components/settings/formSlices.ts` excludes these keys
 * from every slice BY TYPE, so a slice naming one does not compile.
 */
export const GENERAL_FORM_EXCLUDED_KEYS = [
  'chat_model_override',
  'fast_mode_enabled',
] as const;
