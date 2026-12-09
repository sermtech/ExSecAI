import fs from 'fs';
import path from 'path';
import { atomicWrite, ensureDir } from '../../../core/file-ops.js';
import { ServiceError } from '../../../core/service-error.js';

const CLAWHUB_API = 'https://clawhub.ai/api/v1';
const CLAWHUB_CORE_API = 'https://claw-hub-bay.vercel.app/api/v1';

// In-memory cache with TTL
class Cache {
  constructor(ttlMs = 15 * 60 * 1000) {
    this.ttlMs = ttlMs;
    this.entries = new Map();
  }

  get(key) {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (Date.now() - entry.ts > this.ttlMs) {
      this.entries.delete(key);
      return null;
    }
    return entry.value;
  }

  set(key, value) {
    this.entries.set(key, { value, ts: Date.now() });
  }

  invalidate(key) {
    this.entries.delete(key);
  }

  clear() {
    this.entries.clear();
  }
}

// Rate limiter - respects ClawHub 120/min read limit
class RateLimiter {
  constructor(maxPerMinute = 100) {
    this.maxPerMinute = maxPerMinute;
    this.requests = [];
  }

  async acquire() {
    const now = Date.now();
    this.requests = this.requests.filter(t => now - t < 60000);
    if (this.requests.length >= this.maxPerMinute) {
      const waitMs = 60000 - (now - this.requests[0]);
      await new Promise(resolve => setTimeout(resolve, waitMs));
      return this.acquire(); // Re-check after waiting to avoid race condition
    }
    this.requests.push(Date.now());
  }
}

/**
 * A ClawHub failure the route can answer with a real status: 400 bad ref, 404
 * unknown skill, 409 ambiguous slug (with `code` + `matches`), 429 rate limit,
 * 502 any other upstream answer.
 */
export class ClawHubError extends ServiceError {
  constructor(message, status, { code = null, matches = null } = {}) {
    super(message, status);
    this.code = code;
    this.matches = matches;
  }
}

const SLUG_RE = /^[a-z0-9][a-z0-9._-]*$/i;
const OWNER_RE = /^[a-z0-9][a-z0-9_-]*$/i;
const REF_RE = /^@([^/]+)\/([^/]+)$/;

/** `@owner/slug` when the owner is known, else the bare slug. */
const refOf = (slug, owner) => (owner ? `@${owner}/${slug}` : slug);

/**
 * A skill reference: a bare slug (`sonoscli`) or an owner-qualified ref
 * (`@steipete/sonoscli`, the form ClawHub's own 409 `matches[].ref` uses). Several
 * owners may publish one slug, and ClawHub then refuses the bare slug with 409
 * AMBIGUOUS_SKILL_SLUG, so list items carry `ref` and every per-skill call takes it.
 * @param {string} ref
 * @returns {{ slug: string, owner: string|null, ref: string }}
 */
export function parseSkillRef(ref) {
  const bad = () => new ClawHubError(`Invalid skill reference "${ref}": use a slug or @owner/slug`, 400);
  if (!ref || typeof ref !== 'string' || ref.includes('..')) throw bad();
  const m = REF_RE.exec(ref);
  const owner = m ? m[1] : null;
  const slug = m ? m[2] : ref;
  if (!SLUG_RE.test(slug) || (m && !OWNER_RE.test(owner))) throw bad();
  return { slug, owner, ref: refOf(slug, owner) };
}

export class ClawHubService {
  constructor(projectRoot, skillsDir, configDir) {
    this.projectRoot = projectRoot;
    this.skillsDir = skillsDir;
    this.configDir = configDir;
    this.lockFilePath = path.join(configDir, 'installed-skills.json');
    this.searchCache = new Cache(15 * 60 * 1000); // 15 min
    this.detailCache = new Cache(60 * 60 * 1000); // 1 hour
    this.rateLimiter = new RateLimiter(100);
  }

  // --- Validation ---

  _validateSlug(slug) {
    if (!slug || typeof slug !== 'string') {
      throw new ClawHubError('Invalid slug: must be a non-empty string', 400);
    }
    if (slug.includes('..') || slug.includes('/') || slug.includes('\\') || slug.includes('\0')) {
      throw new ClawHubError('Invalid slug: contains path traversal characters', 400);
    }
    if (!SLUG_RE.test(slug)) {
      throw new ClawHubError('Invalid slug: must start with alphanumeric and contain only alphanumeric, hyphens, underscores, dots', 400);
    }
  }

  /** `<CLAWHUB_API>/skills/<slug><suffix>`, plus `owner=` when the ref names one. */
  _skillUrl({ slug, owner }, suffix = '', params = {}) {
    const q = new URLSearchParams(params);
    if (owner) q.set('owner', owner);
    const qs = q.toString();
    return `${CLAWHUB_API}/skills/${encodeURIComponent(slug)}${suffix}${qs ? `?${qs}` : ''}`;
  }

  // --- HTTP helpers ---

  async _fetch(url, options = {}) {
    await this.rateLimiter.acquire();
    const res = await fetch(url, {
      ...options,
      headers: {
        'Accept': 'application/json',
        ...options.headers,
      },
    });

    if (res.status === 429) {
      const retryAfter = res.headers.get('Retry-After');
      throw new ClawHubError(`Rate limited by ClawHub. Retry after ${retryAfter || '60'} seconds.`, 429);
    }

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      let parsed = null;
      try { parsed = JSON.parse(body); } catch { /* not JSON: reported as text below */ }
      if (res.status === 409 && parsed?.code === 'AMBIGUOUS_SKILL_SLUG' && Array.isArray(parsed.matches)) {
        const matches = parsed.matches.map(m => ({
          owner: m.ownerHandle ?? null, slug: m.slug, ref: m.ref ?? refOf(m.slug, m.ownerHandle), url: m.url ?? null,
        }));
        throw new ClawHubError(
          `Several ClawHub skills are named "${parsed.slug}". Pick one: ${matches.map(m => m.ref).join(', ')}`,
          409, { code: parsed.code, matches });
      }
      const detail = parsed?.message || body;
      if (res.status === 404) throw new ClawHubError(`ClawHub: ${detail || 'not found'}`, 404);
      throw new ClawHubError(`ClawHub API error ${res.status}: ${detail}`, 502);
    }

    return res;
  }

  async _fetchJSON(url) {
    const res = await this._fetch(url);
    return res.json();
  }

  _getBaseUrl(registry) {
    return registry === 'clawhub-core' ? CLAWHUB_CORE_API : CLAWHUB_API;
  }

  // --- Search & Browse ---

  async search(query, limit = 20, registry = 'clawhub') {
    if (!query || query.trim().length < 2) {
      return { skills: [], total: 0 };
    }

    const cacheKey = `search:${registry}:${query}:${limit}`;
    const cached = this.searchCache.get(cacheKey);
    if (cached) return cached;

    const base = this._getBaseUrl(registry);
    let result;

    if (registry === 'clawhub-core') {
      // ClawHub-core uses ?q= on /skills endpoint
      const data = await this._fetchJSON(
        `${base}/skills?q=${encodeURIComponent(query)}&sort=score`
      );
      result = {
        skills: (Array.isArray(data) ? data : data.skills || []).map(s => this._normalizeCoreSkill(s)),
        total: Array.isArray(data) ? data.length : (data.total || 0),
      };
    } else {
      // ClawHub uses /search endpoint with vector search (returns { results: [...] })
      const data = await this._fetchJSON(
        `${base}/search?q=${encodeURIComponent(query)}&limit=${limit}`
      );
      const items = Array.isArray(data) ? data : (data.results || data.items || []);
      result = {
        skills: items.map(s => this._normalizeClawHubSkill(s)),
        total: items.length,
      };
    }

    this.searchCache.set(cacheKey, result);
    return result;
  }

  async browse(options = {}) {
    const { limit = 24, cursor = null, sort = 'updated', registry = 'clawhub' } = options;

    const cacheKey = `browse:${registry}:${sort}:${cursor}:${limit}`;
    const cached = this.searchCache.get(cacheKey);
    if (cached) return cached;

    const base = this._getBaseUrl(registry);
    let result;

    if (registry === 'clawhub-core') {
      const params = new URLSearchParams({ sort: 'score' });
      const data = await this._fetchJSON(`${base}/skills?${params}`);
      result = {
        skills: (Array.isArray(data) ? data : data.skills || []).map(s => this._normalizeCoreSkill(s)),
        nextCursor: null,
      };
    } else {
      const params = new URLSearchParams({ limit: String(limit), sort });
      if (cursor) params.set('cursor', cursor);
      const data = await this._fetchJSON(`${base}/skills?${params}`);
      result = {
        skills: (data.items || []).map(s => this._normalizeClawHubSkill(s)),
        nextCursor: data.nextCursor || null,
      };
    }

    this.searchCache.set(cacheKey, result);
    return result;
  }

  /** @param {string} skillRef a slug or `@owner/slug` (parseSkillRef) */
  async getSkillDetails(skillRef, registry = 'clawhub') {
    const parsed = parseSkillRef(skillRef);
    const { slug } = parsed;
    const cacheKey = `detail:${registry}:${parsed.ref}`;
    const cached = this.detailCache.get(cacheKey);
    if (cached) return cached;

    const base = this._getBaseUrl(registry);
    let result;

    if (registry === 'clawhub-core') {
      const data = await this._fetchJSON(`${base}/skills`);
      const skills = Array.isArray(data) ? data : data.skills || [];
      const skill = skills.find(s => (s.slug || s.name || '').toLowerCase() === slug.toLowerCase());
      if (!skill) throw new Error(`Skill "${slug}" not found on ClawHub-core`);
      result = this._normalizeCoreSkill(skill, true);
    } else {
      const data = await this._fetchJSON(this._skillUrl(parsed));
      result = this._normalizeClawHubSkill(data, true);
    }

    // Check if installed
    const installed = this._getInstalledEntry(slug);
    if (installed) {
      /** @type {any} */ (result).installed = true;
      /** @type {any} */ (result).installedVersion = installed.version;
    }

    this.detailCache.set(cacheKey, result);
    return result;
  }

  async getVersionHistory(skillRef) {
    const data = await this._fetchJSON(this._skillUrl(parseSkillRef(skillRef), '/versions'));
    return data.items || data.versions || data || [];
  }

  async previewSkillContent(skillRef, registry = 'clawhub') {
    if (registry === 'clawhub-core') {
      // ClawHub-core: try fetching SKILL.md from the repo URL
      const details = await this.getSkillDetails(skillRef, registry);
      return { content: details.description || 'No SKILL.md preview available for ClawHub-core skills.' };
    }

    const data = await this._fetch(this._skillUrl(parseSkillRef(skillRef), '/file', { path: 'SKILL.md' }));
    const content = await data.text();
    return { content };
  }

  // --- Installation ---

  /** @param {string} skillRef a slug or `@owner/slug`; the skill dir and lock key are the slug */
  async installSkill(skillRef, version, registry = 'clawhub') {
    const { slug, owner, ref } = parseSkillRef(skillRef);
    // Check if already installed
    const existing = this._getInstalledEntry(slug);
    if (existing) {
      throw new Error(`Skill "${slug}" is already installed (version ${existing.version}). Use update instead.`);
    }

    let skillContent;
    let metadata;

    if (registry === 'clawhub-core') {
      // For core registry, fetch skill details and create a basic SKILL.md
      const details = await this.getSkillDetails(slug, registry);
      skillContent = details.skillMd || `# ${details.name}\n\n${details.description}\n`;
      metadata = {
        slug,
        registry: 'clawhub-core',
        version: details.version || '0.0.0',
        name: details.name || slug,
        author: details.author || 'unknown',
        downloadCount: 0,
        stars: 0,
      };
    } else {
      // For clawhub, fetch the SKILL.md content -- the same owner's the preview showed.
      const preview = await this.previewSkillContent(ref, registry);
      skillContent = preview.content;

      // Get metadata
      const details = await this.getSkillDetails(ref, registry);
      const skillOwner = owner || details.owner || null;
      metadata = {
        slug,
        owner: skillOwner,
        ref: refOf(slug, skillOwner),
        registry: 'clawhub',
        version: version || details.latestVersion || '0.0.0',
        name: details.name || slug,
        author: details.author || 'unknown',
        downloadCount: details.downloadCount || 0,
        stars: details.stars || 0,
      };
    }

    // Write skill to .pi/skills/{slug}/SKILL.md
    const skillDir = path.join(this.skillsDir, slug);
    ensureDir(skillDir);
    atomicWrite(path.join(skillDir, 'SKILL.md'), skillContent);

    // Update lock file
    const lock = this._readLockFile();
    lock.skills[slug] = {
      ...metadata,
      installedAt: new Date().toISOString(),
    };
    this._writeLockFile(lock);

    // Invalidate caches so search/browse results reflect installed status
    this.detailCache.clear(); // keyed by ref, so one slug may sit under several keys
    this.searchCache.clear();

    return { ok: true, skill: lock.skills[slug] };
  }

  async uninstallSkill(slug) {
    this._validateSlug(slug);
    const installed = this._getInstalledEntry(slug);
    if (!installed) {
      throw new Error(`Skill "${slug}" is not installed from a registry.`);
    }

    // Remove skill directory
    const skillDir = path.join(this.skillsDir, slug);
    if (fs.existsSync(skillDir)) {
      fs.rmSync(skillDir, { recursive: true, force: true });
    }

    // Update lock file
    const lock = this._readLockFile();
    delete lock.skills[slug];
    this._writeLockFile(lock);

    // Invalidate caches so search/browse results reflect uninstalled status
    this.detailCache.clear();
    this.searchCache.clear();

    return { ok: true };
  }

  async updateSkill(slug, toVersion) {
    this._validateSlug(slug);
    const installed = this._getInstalledEntry(slug);
    if (!installed) {
      throw new Error(`Skill "${slug}" is not installed from a registry.`);
    }

    const registry = installed.registry || 'clawhub';

    // Fetch latest SKILL.md
    let skillContent;
    if (registry === 'clawhub-core') {
      const details = await this.getSkillDetails(slug, registry);
      skillContent = details.skillMd || `# ${details.name}\n\n${details.description}\n`;
    } else {
      const preview = await this.previewSkillContent(installed.ref || slug, registry);
      skillContent = preview.content;
    }

    // Overwrite SKILL.md
    const skillDir = path.join(this.skillsDir, slug);
    ensureDir(skillDir);
    atomicWrite(path.join(skillDir, 'SKILL.md'), skillContent);

    // Get latest version info
    let latestVersion = toVersion;
    if (!latestVersion && registry === 'clawhub') {
      const details = await this.getSkillDetails(installed.ref || slug, registry);
      latestVersion = details.latestVersion || installed.version;
    }

    // Update lock file
    const lock = this._readLockFile();
    lock.skills[slug] = {
      ...installed,
      version: latestVersion || installed.version,
      updatedAt: new Date().toISOString(),
    };
    this._writeLockFile(lock);

    // Invalidate caches so search/browse results reflect updated version
    this.detailCache.clear();
    this.searchCache.clear();

    return { ok: true, skill: lock.skills[slug] };
  }

  async checkUpdates() {
    const lock = this._readLockFile();
    const updates = [];
    const entries = Object.entries(lock.skills).filter(
      ([, info]) => info.registry !== 'clawhub-core'
    );

    // Batch checks in groups of 5 to avoid rate limit issues
    const BATCH_SIZE = 5;
    for (let i = 0; i < entries.length; i += BATCH_SIZE) {
      const batch = entries.slice(i, i + BATCH_SIZE);
      const results = await Promise.allSettled(
        batch.map(async ([slug, info]) => {
          const details = await this.getSkillDetails(info.ref || slug, 'clawhub');
          if (details.latestVersion && details.latestVersion !== info.version) {
            return { slug, name: info.name, installed: info.version, latest: details.latestVersion };
          }
          return null;
        })
      );
      for (const result of results) {
        if (result.status === 'fulfilled' && result.value) {
          updates.push(result.value);
        }
      }
    }

    return updates;
  }

  // --- Installed skills ---

  getInstalledSkills() {
    const lock = this._readLockFile();
    return Object.values(lock.skills);
  }

  isInstalled(slug) {
    return !!this._getInstalledEntry(slug);
  }

  // --- Lock file management ---

  _readLockFile() {
    if (this._lockCache) return this._lockCache;
    try {
      const content = fs.readFileSync(this.lockFilePath, 'utf8');
      this._lockCache = JSON.parse(content);
    } catch {
      this._lockCache = { version: '1.0.0', skills: {} };
    }
    return this._lockCache;
  }

  _writeLockFile(lock) {
    ensureDir(path.dirname(this.lockFilePath));
    atomicWrite(this.lockFilePath, JSON.stringify(lock, null, 2) + '\n');
    this._lockCache = lock;
  }

  _getInstalledEntry(slug) {
    const lock = this._readLockFile();
    return lock.skills[slug] || null;
  }

  // --- Normalization helpers ---

  _normalizeClawHubSkill(raw, isDetail = false) {
    // Detail API wraps data: { skill: {...}, latestVersion: {...}, owner: {...} }
    // List API returns flat items with nested stats
    const skill = isDetail ? (raw.skill || raw) : raw;
    const owner = isDetail ? (raw.owner || {}) : {};
    const latestVer = isDetail ? (raw.latestVersion || {}) : {};
    const stats = skill.stats || {};
    // List and search items carry `ownerHandle`; a detail answer carries `owner.handle`.
    const ownerHandle = raw.ownerHandle || skill.ownerHandle || owner.handle || skill.owner?.handle || null;
    const base = {
      slug: skill.slug || '',
      owner: ownerHandle,
      ref: refOf(skill.slug || '', ownerHandle),
      name: skill.displayName || skill.name || skill.slug || '',
      description: skill.summary || skill.description || '',
      author: owner.handle || skill.owner?.handle || skill.author || '',
      downloadCount: stats.downloads || stats.installsAllTime || skill.downloads || 0,
      stars: stats.stars || skill.stars || 0,
      latestVersion: latestVer.version || skill.latestVersion?.version || skill.version || (typeof skill.latestVersion === 'string' ? skill.latestVersion : ''),
      updatedAt: skill.updatedAt ? new Date(skill.updatedAt).toISOString() : '',
      registry: 'clawhub',
    };
    if (isDetail) {
      return { ...base, tags: Array.isArray(skill.tags) ? skill.tags : [], license: skill.license || '', installed: false, installedVersion: null };
    }
    return { ...base, score: skill.score || 0, installed: this.isInstalled(skill.slug) };
  }

  _normalizeCoreSkill(raw, isDetail = false) {
    const slug = raw.slug || raw.name || '';
    const base = {
      slug,
      name: raw.name || raw.slug || '',
      description: raw.description || '',
      author: raw.author?.name || raw.author || '',
      downloadCount: 0,
      stars: raw.score || 0,
      latestVersion: raw.version || '',
      updatedAt: raw.updated_at || '',
      capabilities: raw.capabilities || [],
      registry: 'clawhub-core',
    };
    if (isDetail) {
      return { ...base, dependencies: raw.dependencies || [], skillMd: raw.skill_md || null, installed: false, installedVersion: null };
    }
    return { ...base, installed: this.isInstalled(slug) };
  }
}
