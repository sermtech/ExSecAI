/**
 * `@openuidev/react-lang` auto-mounts its Inspect widget onto the page in development
 * unless this flag is already set when its module evaluates. Every module that imports a
 * react-lang VALUE (UiBlockView.tsx, uiLibrary.ts) imports this one FIRST -- ES modules
 * evaluate in import order -- so the dev server looks like production, where the bundler
 * removes the widget anyway. A type-only import evaluates nothing and needs no guard.
 */
(globalThis as Record<symbol, unknown>)[Symbol.for('openui.devtools.autoMount')] = true;

export {};
