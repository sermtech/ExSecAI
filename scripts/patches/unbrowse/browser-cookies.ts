/**
 * Extract cookies directly from Chrome/Firefox SQLite databases.
 * Adapted from github.com/jawond/bird — generalized for any domain.
 *
 * Chrome cookies are AES-128-CBC encrypted with a key from the macOS keychain.
 * Firefox cookies are stored unencrypted.
 *
 * This avoids needing to launch a browser or close Chrome (reads a copy of the DB).
 */

import { execSync, execFileSync } from "node:child_process";
import { createDecipheriv, pbkdf2Sync } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir, homedir, platform } from "node:os";
import { join } from "node:path";
import { log } from "../logger.js";
import { getRegistrableDomain, isDomainMatch } from "../domain.js";

export interface BrowserCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: string;
  expires: number;
}

export interface ExtractionResult {
  cookies: BrowserCookie[];
  source: string | null;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

function getChromeCookiesPath(profile?: string): string {
  const home = homedir();
  const profileDir = profile || "Default";
  if (platform() === "darwin") {
    return join(home, "Library", "Application Support", "Google", "Chrome", profileDir, "Cookies");
  }
  if (platform() === "win32") {
    const appData = process.env.LOCALAPPDATA ?? join(home, "AppData", "Local");
    // Chrome 96+ moved cookies to Network/ subdirectory
    const networkPath = join(appData, "Google", "Chrome", "User Data", profileDir, "Network", "Cookies");
    if (existsSync(networkPath)) return networkPath;
    return join(appData, "Google", "Chrome", "User Data", profileDir, "Cookies");
  }
  return join(home, ".config", "google-chrome", profileDir, "Cookies");
}

function getFirefoxProfilesRoot(): string | null {
  const home = homedir();
  if (platform() === "darwin") {
    return join(home, "Library", "Application Support", "Firefox", "Profiles");
  }
  if (platform() === "linux") {
    return join(home, ".mozilla", "firefox");
  }
  if (platform() === "win32") {
    const appData = process.env.APPDATA;
    if (!appData) return null;
    return join(appData, "Mozilla", "Firefox", "Profiles");
  }
  return null;
}

function pickFirefoxProfile(profilesRoot: string, profile?: string): string | null {
  if (profile) {
    const candidate = join(profilesRoot, profile, "cookies.sqlite");
    return existsSync(candidate) ? candidate : null;
  }
  const entries = readdirSync(profilesRoot, { withFileTypes: true });
  const defaultRelease = entries.find((e) => e.isDirectory() && e.name.includes("default-release"));
  const targetDir = defaultRelease?.name ?? entries.find((e) => e.isDirectory())?.name;
  if (!targetDir) return null;
  const candidate = join(profilesRoot, targetDir, "cookies.sqlite");
  return existsSync(candidate) ? candidate : null;
}

function getFirefoxCookiesPath(profile?: string): string | null {
  const profilesRoot = getFirefoxProfilesRoot();
  if (!profilesRoot || !existsSync(profilesRoot)) return null;
  return pickFirefoxProfile(profilesRoot, profile);
}

// ---------------------------------------------------------------------------
// Chrome decryption (macOS — uses keychain + PBKDF2 + AES-128-CBC)
// ---------------------------------------------------------------------------

let _chromeKeyCache: Buffer | null = null;
let _chromeKeyType: "cbc" | "gcm" | null = null;

function getChromeDecryptionKey(): Buffer | null {
  if (_chromeKeyCache) return _chromeKeyCache;

  if (platform() === "darwin") {
    try {
      const keyOutput = execSync(
        'security find-generic-password -s "Chrome Safe Storage" -w 2>/dev/null || echo ""',
        { encoding: "utf8" },
      ).trim();
      if (!keyOutput) return null;
      _chromeKeyCache = pbkdf2Sync(keyOutput, "saltysalt", 1003, 16, "sha1");
      _chromeKeyType = "cbc";
      return _chromeKeyCache;
    } catch {
      return null;
    }
  }

  if (platform() === "win32") {
    // Windows: Chrome uses AES-256-GCM with DPAPI-protected key from Local State
    try {
      const appData = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
      const localStatePath = join(appData, "Google", "Chrome", "User Data", "Local State");
      if (!existsSync(localStatePath)) return null;

      const localState = JSON.parse(readFileSync(localStatePath, "utf8"));
      const encKeyB64 = localState?.os_crypt?.encrypted_key;
      if (!encKeyB64) return null;

      const encKey = Buffer.from(encKeyB64, "base64");
      // Verify DPAPI prefix
      if (encKey.subarray(0, 5).toString("utf8") !== "DPAPI") return null;

      // Use PowerShell for DPAPI decryption (available on all Windows 10+)
      const encB64ForPs = encKey.subarray(5).toString("base64");
      const psScript = `
        Add-Type -AssemblyName System.Security
        $enc = [Convert]::FromBase64String('${encB64ForPs}')
        $dec = [Security.Cryptography.ProtectedData]::Unprotect($enc, $null, 'CurrentUser')
        [Convert]::ToBase64String($dec)
      `.trim();
      const result = execSync(
        `powershell.exe -NoProfile -NonInteractive -Command "${psScript.replace(/"/g, '\\"')}"`,
        { encoding: "utf8", timeout: 10000, windowsHide: true },
      ).trim();
      if (!result) return null;

      _chromeKeyCache = Buffer.from(result, "base64");
      _chromeKeyType = "gcm";
      log("auth", `Chrome AES key decrypted via DPAPI (${_chromeKeyCache.length} bytes)`);
      return _chromeKeyCache;
    } catch (err) {
      log("auth", `Windows DPAPI Chrome key extraction failed: ${err}`);
      return null;
    }
  }

  // TODO: Linux support (SecretService / libsecret)
  return null;
}

function decryptChromeValue(encryptedHex: string): string | null {
  try {
    const buf = Buffer.from(encryptedHex, "hex");
    if (buf.length < 4) return null;

    const version = buf.subarray(0, 3).toString("utf8");
    if (version !== "v10" && version !== "v11") {
      // Not encrypted
      return buf.toString("utf8");
    }

    const key = getChromeDecryptionKey();
    if (!key) return null;

    const payload = buf.subarray(3);

    // Windows: AES-256-GCM (12-byte nonce, then ciphertext+tag)
    if (_chromeKeyType === "gcm") {
      try {
        const nonce = payload.subarray(0, 12);
        const ciphertextWithTag = payload.subarray(12);
        // GCM tag is the last 16 bytes
        const tagStart = ciphertextWithTag.length - 16;
        const ciphertext = ciphertextWithTag.subarray(0, tagStart);
        const tag = ciphertextWithTag.subarray(tagStart);
        const decipher = createDecipheriv("aes-256-gcm", key, nonce);
        (decipher as any).setAuthTag(tag);
        const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        return decrypted.toString("utf8");
      } catch {
        return null;
      }
    }

    // macOS: AES-128-CBC
    // Modern Chrome (v131+) prepends a 32-byte header (key derivation nonce)
    // before the actual AES-128-CBC ciphertext.  The second 16-byte block of
    // the raw payload acts as the CBC IV for the remaining ciphertext.
    // Fallback: legacy format has no header (IV = 16 x 0x20 space bytes).
    if (payload.length >= 48) {
      try {
        const iv = payload.subarray(16, 32);
        const encrypted = payload.subarray(32);
        const decipher = createDecipheriv("aes-128-cbc", key, iv);
        decipher.setAutoPadding(true);
        const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
        const val = decrypted.toString("utf8").replace(/[^\x20-\x7E]/g, "");
        if (val.length > 0) return val;
      } catch { /* fall through to legacy */ }
    }

    // Legacy format: IV = 16 bytes of space, ciphertext starts right after version
    const iv = Buffer.alloc(16, 0x20);
    const decipher = createDecipheriv("aes-128-cbc", key, iv);
    decipher.setAutoPadding(true);
    const decrypted = Buffer.concat([decipher.update(payload), decipher.final()]);
    return decrypted.toString("utf8").replace(/[^\x20-\x7E]/g, "");
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// SQLite helpers — copy DB to temp dir, query, cleanup
// ---------------------------------------------------------------------------

function withTempCopy<T>(dbPath: string, fn: (tempPath: string) => T): T {
  const tempDir = mkdtempSync(join(tmpdir(), "unbrowse-cookies-"));
  const tempDb = join(tempDir, "cookies.db");
  try {
    let copied = false;

    // Try direct copy first (works when browser is closed)
    try {
      copyFileSync(dbPath, tempDb);
      for (const ext of ["-wal", "-shm"]) {
        const src = dbPath + ext;
        if (existsSync(src)) copyFileSync(src, tempDb + ext);
      }
      copied = true;
    } catch {
      // File locked by browser -- try platform-specific fallback
    }

    // Windows: Chrome holds an exclusive lock on the Cookies DB.
    // Volume Shadow Copy is the only reliable method but requires admin.
    // Try 'esentutl /y' (built-in VSS copy tool, also may need admin).
    if (!copied && platform() === "win32") {
      try {
        const winPath = dbPath.replace(/\//g, "\\");
        const winDest = tempDb.replace(/\//g, "\\");
        execSync(`esentutl.exe /y "${winPath}" /d "${winDest}" /o`, {
          timeout: 15000,
          windowsHide: true,
          stdio: "pipe",
        });
        if (existsSync(tempDb)) {
          copied = true;
          log("auth", "copied locked Chrome DB via esentutl");
        }
      } catch (err) {
        log("auth", `esentutl copy failed (may need admin): ${err}`);
      }
    }

    if (!copied) {
      throw new Error(`Cannot copy locked database: ${dbPath}`);
    }

    return fn(tempDb);
  } finally {
    try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

function sqliteQuery(dbPath: string, sql: string): string {
  return execFileSync("sqlite3", ["-separator", "|", dbPath, sql], {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  }).trim();
}

// ---------------------------------------------------------------------------
// Domain matching helpers for SQL WHERE clauses
// ---------------------------------------------------------------------------

function buildDomainWhereClause(domain: string, column: string): string {
  const reg = getRegistrableDomain(domain);
  // Match exact domains: .example.com, example.com, plus common subdomains
  const variants = new Set([
    reg,
    `.${reg}`,
    domain,
    `.${domain}`,
    `www.${reg}`,
    `.www.${reg}`,
  ]);
  const escaped = [...variants].map((d) => `'${d.replace(/'/g, "''")}'`);
  // Also match any subdomain via LIKE (e.g. .api.example.com, .sg.example.com)
  const likePattern = `'%.${reg.replace(/'/g, "''")}'`;
  return `(${column} IN (${escaped.join(", ")}) OR ${column} LIKE ${likePattern})`;
}

// ---------------------------------------------------------------------------
// Chrome extraction
// ---------------------------------------------------------------------------

export function extractFromChrome(
  domain: string,
  opts?: { profile?: string },
): ExtractionResult {
  const warnings: string[] = [];
  const dbPath = getChromeCookiesPath(opts?.profile);

  if (!existsSync(dbPath)) {
    warnings.push(`Chrome cookies DB not found at ${dbPath}`);
    return { cookies: [], source: null, warnings };
  }

  try {
    const cookies = withTempCopy(dbPath, (tempDb) => {
      const where = buildDomainWhereClause(domain, "host_key");
      const sql = `SELECT name, hex(encrypted_value) as ev, host_key, path, is_secure, is_httponly, samesite, expires_utc FROM cookies WHERE ${where};`;
      const rows = sqliteQuery(tempDb, sql);
      if (!rows) return [];

      const results: BrowserCookie[] = [];
      for (const line of rows.split("\n")) {
        const parts = line.split("|");
        if (parts.length < 8) continue;
        const [name, encHex, host, cookiePath, secure, httpOnly, sameSite, expiresUtc] = parts;
        const value = decryptChromeValue(encHex);
        if (!value) continue;

        results.push({
          name,
          value,
          domain: host,
          path: cookiePath || "/",
          secure: secure === "1",
          httpOnly: httpOnly === "1",
          sameSite: sameSite === "0" ? "None" : sameSite === "1" ? "Lax" : "Strict",
          // Chrome stores expiry as microseconds since 1601-01-01
          expires: expiresUtc === "0" ? -1 : Math.floor(
            (Number(expiresUtc) - 11644473600000000) / 1000000
          ),
        });
      }
      return results;
    });

    const source = opts?.profile ? `Chrome profile "${opts.profile}"` : "Chrome default profile";
    if (cookies.length === 0) {
      warnings.push(`No cookies for ${domain} found in ${source}`);
    }
    log("auth", `extracted ${cookies.length} cookies for ${domain} from ${source}`);
    return { cookies, source: cookies.length > 0 ? source : null, warnings };
  } catch (err) {
    warnings.push(`Chrome extraction failed: ${err instanceof Error ? err.message : err}`);
    return { cookies: [], source: null, warnings };
  }
}

// ---------------------------------------------------------------------------
// Firefox extraction
// ---------------------------------------------------------------------------

export function extractFromFirefox(
  domain: string,
  opts?: { profile?: string },
): ExtractionResult {
  const warnings: string[] = [];
  const dbPath = getFirefoxCookiesPath(opts?.profile);

  if (!dbPath) {
    warnings.push("Firefox cookies DB not found");
    return { cookies: [], source: null, warnings };
  }

  try {
    const cookies = withTempCopy(dbPath, (tempDb) => {
      const where = buildDomainWhereClause(domain, "host");
      const sql = `SELECT name, value, host, path, isSecure, isHttpOnly, sameSite, expiry FROM moz_cookies WHERE ${where};`;
      const rows = sqliteQuery(tempDb, sql);
      if (!rows) return [];

      const results: BrowserCookie[] = [];
      for (const line of rows.split("\n")) {
        const parts = line.split("|");
        if (parts.length < 8) continue;
        const [name, value, host, cookiePath, secure, httpOnly, sameSite, expiry] = parts;
        if (!name || !value) continue;

        results.push({
          name,
          value,
          domain: host,
          path: cookiePath || "/",
          secure: secure === "1",
          httpOnly: httpOnly === "1",
          sameSite: sameSite === "0" ? "None" : sameSite === "1" ? "Lax" : "Strict",
          expires: Number(expiry) || -1,
        });
      }
      return results;
    });

    const source = opts?.profile ? `Firefox profile "${opts.profile}"` : "Firefox default profile";
    if (cookies.length === 0) {
      warnings.push(`No cookies for ${domain} found in ${source}`);
    }
    log("auth", `extracted ${cookies.length} cookies for ${domain} from ${source}`);
    return { cookies, source: cookies.length > 0 ? source : null, warnings };
  } catch (err) {
    warnings.push(`Firefox extraction failed: ${err instanceof Error ? err.message : err}`);
    return { cookies: [], source: null, warnings };
  }
}

// ---------------------------------------------------------------------------
// Unified extraction — tries Firefox first, then Chrome (bird's priority)
// ---------------------------------------------------------------------------

export function extractBrowserCookies(
  domain: string,
  opts?: { chromeProfile?: string; firefoxProfile?: string },
): ExtractionResult {
  // Try Firefox first (no decryption needed, more reliable)
  const ff = extractFromFirefox(domain, { profile: opts?.firefoxProfile });
  if (ff.cookies.length > 0) return ff;

  // Fall back to Chrome
  const chrome = extractFromChrome(domain, { profile: opts?.chromeProfile });
  chrome.warnings.push(...ff.warnings);
  return chrome;
}
