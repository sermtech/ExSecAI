import path from 'path';

/**
 * Validate and resolve a relative file path against a root directory.
 * Prevents path traversal attacks.
 * Returns { normalized, absolute } or throws on invalid path.
 */
export function validateFilePath(projectRoot, relativePath) {
  if (!relativePath && relativePath !== '') {
    throw new Error('Path is required');
  }

  // Normalize the root to use native path separators (handles forward slashes on Windows)
  const normalizedRoot = path.resolve(projectRoot);

  // path.resolve handles normalization and traversal resolution
  const absolute = path.resolve(normalizedRoot, relativePath);

  // Ensure resolved path stays within project root
  const rootWithSep = normalizedRoot + path.sep;
  if (absolute !== normalizedRoot && !absolute.startsWith(rootWithSep)) {
    throw new Error('Path traversal attempt detected');
  }

  // Compute normalized relative path for API responses (forward slashes)
  const normalized = path.relative(projectRoot, absolute);
  return { normalized, absolute };
}

// File-type classification lives in file-types.js (the one table) and
// file-sniff.js; this module only guards paths.
