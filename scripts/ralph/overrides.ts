import * as fs from "fs";
import * as path from "path";

export type OverrideAction = "skip" | "force-pass" | "force-fail" | null;

export interface CriticOverride {
  action: OverrideAction;
  message?: string; // used only by force-fail
}

// ---------------------------------------------------------------------------
// steering.md ## Critic Overrides parser
// ---------------------------------------------------------------------------

function parseCriticOverridesSection(content: string): Map<string, CriticOverride> {
  const map = new Map<string, CriticOverride>();
  const sectionMatch = content.match(/##\s+Critic Overrides\s*\n([\s\S]*?)(?=\n##\s|$)/);
  if (!sectionMatch) return map;

  for (const line of sectionMatch[1].split("\n")) {
    const trimmed = line.trim();

    const skipM = trimmed.match(/^-\s+skip:\s+(US-[\w-]+)/i);
    if (skipM) { map.set(skipM[1].toUpperCase(), { action: "skip" }); continue; }

    const fpM = trimmed.match(/^-\s+force-pass:\s+(US-[\w-]+)/i);
    if (fpM) { map.set(fpM[1].toUpperCase(), { action: "force-pass" }); continue; }

    const ffM = trimmed.match(/^-\s+force-fail:\s+(US-[\w-]+)(?:\s+"([^"]*)")?/i);
    if (ffM) { map.set(ffM[1].toUpperCase(), { action: "force-fail", message: ffM[2] || undefined }); continue; }
  }
  return map;
}

/**
 * Remove one-shot directives (force-pass / force-fail) from steering.md for the given story IDs.
 * Persistent 'skip:' directives are left untouched.
 */
function consumeOneShot(steeringPath: string, storyId: string): void {
  if (!fs.existsSync(steeringPath)) return;
  let content = fs.readFileSync(steeringPath, "utf-8");
  const id = storyId.toUpperCase();
  // Remove force-pass line
  content = content.replace(new RegExp(`^\\s*-\\s+force-pass:\\s+${id}[^\\n]*\\n?`, "im"), "");
  // Remove force-fail line
  content = content.replace(new RegExp(`^\\s*-\\s+force-fail:\\s+${id}(?:\\s+"[^"]*")?[^\\n]*\\n?`, "im"), "");
  fs.writeFileSync(steeringPath, content, "utf-8");
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Determine the effective critic override for a story.
 *
 * Precedence (highest to lowest):
 *   1. Per-story `Critic: skip` field in the PRD (storyCriticField)
 *   2. steering.md ## Critic Overrides section (skip / force-pass / force-fail)
 *   3. .gan-skip-critic file in ganDir (one-shot ad-hoc skip)
 *
 * One-shot directives (force-pass, force-fail, .gan-skip-critic) are consumed after being read.
 */
export function getEffectiveOverride(
  storyId: string,
  storyCriticField: string | undefined,
  ganDir: string,
): CriticOverride {
  // 1. PRD-level Critic: field
  if (storyCriticField?.toLowerCase().trim() === "skip") {
    return { action: "skip" };
  }

  // 2. steering.md
  const steeringPath = path.join(ganDir, "steering.md");
  if (fs.existsSync(steeringPath)) {
    const content = fs.readFileSync(steeringPath, "utf-8");
    const overrides = parseCriticOverridesSection(content);
    const entry = overrides.get(storyId.toUpperCase());
    if (entry) {
      // Consume one-shot directives
      if (entry.action === "force-pass" || entry.action === "force-fail") {
        consumeOneShot(steeringPath, storyId);
      }
      return entry;
    }
  }

  // 3. .gan-skip-critic file (consumed on read)
  const skipFile = path.join(ganDir, ".gan-skip-critic");
  if (fs.existsSync(skipFile)) {
    try { fs.unlinkSync(skipFile); } catch { /* best-effort */ }
    return { action: "skip" };
  }

  return { action: null };
}
