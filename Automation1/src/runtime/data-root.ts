import { existsSync } from "node:fs";

/**
 * Resolve the data root for engine-run artifacts (SQLite files, captured
 * writes). Precedence: explicit flag > env > default.
 *
 * Fail fast: an EXPLICITLY set root (flag or env) must already exist. Only
 * the default root may be created lazily. Nothing in the engine infers a
 * root silently -- a typo in a flag must surface immediately, not create an
 * empty directory tree somewhere unintended.
 */
export function resolveDataRoot(options: {
  explicit?: string;
  env?: string;
  default: string;
}): string {
  if (options.explicit !== undefined && options.explicit !== "") {
    if (!existsSync(options.explicit)) {
      throw new Error(`Data root does not exist: ${options.explicit}`);
    }
    return options.explicit;
  }
  if (options.env !== undefined && options.env !== "") {
    if (!existsSync(options.env)) {
      throw new Error(`Data root does not exist: ${options.env}`);
    }
    return options.env;
  }
  return options.default;
}