// Skill Management
export interface Skill {
  name: string;
  dirName: string;
  instructions: string;
  usagePattern: string;
  examples: string;
  content: string;
  category?: string;
  source?: string;
  editable?: boolean;
}

export interface SkillSummary {
  name: string;
  instructions: string;
  category?: string;
  source?: string;
  editable?: boolean;
}

// ClawHub Registry
interface RegistrySkillFields {
  slug: string;
  name: string;
  description: string;
  author: string;
  downloadCount: number;
  stars: number;
  latestVersion: string;
  updatedAt: string;
  score?: number;
  capabilities?: string[];
  installed?: boolean;
}

/**
 * Several ClawHub owners may publish one slug, and ClawHub refuses the bare
 * slug with 409 AMBIGUOUS_SKILL_SLUG, so a ClawHub item carries `ref`
 * (`@owner/slug`, or the bare slug when no owner is known) and every per-skill
 * call addresses it by that (`lib/api/registry#registryRef`). A ClawHub-core
 * item has no owner: its slug is the whole reference.
 */
export type RegistrySkill = RegistrySkillFields & (
  | { registry: 'clawhub'; owner: string | null; ref: string }
  | { registry: 'clawhub-core'; owner?: undefined; ref?: undefined }
);

export type RegistrySkillDetails = RegistrySkill & {
  tags?: string[];
  license?: string;
  dependencies?: string[];
  installedVersion?: string | null;
};

/** One candidate in a 409 AMBIGUOUS_SKILL_SLUG answer's `matches`. */
export interface RegistrySkillMatch {
  owner: string | null;
  slug: string;
  ref: string;
  url: string | null;
}

export interface InstalledRegistrySkill {
  /** The skill's folder under .pi/skills and its lock-file key. */
  slug: string;
  /** Absent on ClawHub-core skills and on skills installed before refs existed. */
  owner?: string | null;
  ref?: string;
  registry: 'clawhub' | 'clawhub-core';
  version: string;
  installedAt: string;
  updatedAt?: string;
  name: string;
  author: string;
  downloadCount?: number;
  stars?: number;
}

export interface RegistrySearchResult {
  skills: RegistrySkill[];
  total?: number;
  nextCursor?: string | null;
}

export interface SkillVersion {
  version: string;
  publishedAt?: string;
  changelog?: string;
  changelogSource?: string;
}
