/**
 * Types for `ui-library.js`, hand-written for the same reason `endword.d.ts` is: the
 * client imports the ONE component library definition without widening `allowJs` across
 * the client tsconfig. The library type is whatever the injected `createLibrary` returns.
 */
export declare const UI_ROOT: 'Stack';
export declare const UI_COMPONENT_NAMES: readonly string[];

/** Each side injects its own zod and OpenUI build (lang-core on the server, react-lang here). */
export declare function buildUiLibrary<L>(deps: {
  z: unknown;
  defineComponent: (config: never) => unknown;
  createLibrary: (input: never) => L;
  renderers?: Record<string, unknown>;
}): L;
