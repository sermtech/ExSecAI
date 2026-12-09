import fs from 'fs/promises';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import path from 'path';

const UPLOADS_DIR = '.dashboard-uploads';
const MAX_AGE_MS = 60 * 60 * 1000; // 1 hour

// PDF magic bytes: %PDF (hex 25 50 44 46)
const PDF_MAGIC = Buffer.from([0x25, 0x50, 0x44, 0x46]);

/**
 * Sanitize a filename for safe filesystem use.
 * @param {string} name
 * @returns {string}
 */
function sanitizeName(name) {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100);
}

/**
 * Build the prompt block injected when a PDF is saved to disk.
 * Shared between WebSocket and Telegram channels.
 * @param {string} fileName - Original filename
 * @param {string} savedPath - Absolute path where the file was saved
 * @returns {string}
 */
export function buildPdfPromptBlock(fileName, savedPath) {
  return `[PDF saved: ${fileName}]\nFile path: ${savedPath}\nUse your read tool to view this PDF file.`;
}

/**
 * Save a PDF upload to the .dashboard-uploads/ directory.
 * Validates that the data is non-empty and starts with PDF magic bytes.
 * @param {string} projectRoot - Absolute path to the project root
 * @param {string} originalName - Original filename
 * @param {string} base64Data - Base64-encoded PDF data
 * @returns {string} Absolute path to the saved file
 */
export function savePdfUpload(projectRoot, originalName, base64Data) {
  if (!base64Data || typeof base64Data !== 'string' || base64Data.length === 0) {
    throw new Error('Empty or invalid base64 data for PDF upload');
  }

  const buffer = Buffer.from(base64Data, 'base64');

  // Check for %PDF magic within first 1024 bytes (spec allows offset for BOM/whitespace)
  const searchRange = buffer.subarray(0, Math.min(buffer.length, 1024));
  if (searchRange.indexOf(PDF_MAGIC) === -1) {
    throw new Error('Data does not appear to be a valid PDF (missing %PDF header)');
  }

  return saveUpload(projectRoot, originalName, buffer, 'pdf');
}

/**
 * Save any upload to the .dashboard-uploads/ directory as
 * `<prefix>-<timestamp>-<rand>-<safeName>`. No content check: callers that need
 * one (savePdfUpload) do it first. The 1-hour cleanup sweep applies.
 * @param {string} projectRoot - Absolute path to the project root
 * @param {string} originalName - Original filename
 * @param {Buffer} buffer - File bytes
 * @param {string} prefix - Filename prefix naming the source (pdf, wa-video, ...)
 * @returns {string} Absolute path to the saved file
 */
export function saveUpload(projectRoot, originalName, buffer, prefix) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('Empty upload buffer');
  }

  const uploadsDir = path.join(projectRoot, UPLOADS_DIR);
  if (!existsSync(uploadsDir)) {
    mkdirSync(uploadsDir, { recursive: true });
  }

  const timestamp = Date.now();
  const rand = Math.random().toString(36).slice(2, 8);
  const safeName = sanitizeName(originalName);
  const fileName = `${prefix}-${timestamp}-${rand}-${safeName}`;
  const filePath = path.join(uploadsDir, fileName);

  writeFileSync(filePath, buffer);

  return filePath;
}

/**
 * Delete uploaded files older than MAX_AGE_MS (1 hour).
 * Called opportunistically on each upload. Async and non-throwing.
 * @param {string} projectRoot
 */
export async function cleanupOldUploads(projectRoot) {
  const uploadsDir = path.join(projectRoot, UPLOADS_DIR);
  try {
    const entries = await fs.readdir(uploadsDir);
    const now = Date.now();
    for (const entry of entries) {
      const filePath = path.join(uploadsDir, entry);
      try {
        const stat = await fs.stat(filePath);
        if (now - stat.mtimeMs > MAX_AGE_MS) {
          await fs.unlink(filePath);
        }
      } catch {
        // Ignore individual file errors
      }
    }
  } catch {
    // Directory doesn't exist or other error -- nothing to clean
  }
}

/**
 * Delete all files in the uploads directory.
 * Called on session reset. Async and non-throwing.
 * @param {string} projectRoot
 */
export async function cleanupAllUploads(projectRoot) {
  const uploadsDir = path.join(projectRoot, UPLOADS_DIR);
  try {
    const entries = await fs.readdir(uploadsDir);
    for (const entry of entries) {
      try {
        await fs.unlink(path.join(uploadsDir, entry));
      } catch {
        // Ignore individual file errors
      }
    }
  } catch {
    // Directory doesn't exist or other error -- nothing to clean
  }
}
