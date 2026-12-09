// Chat "Skill Extract": a light, once-per-conversation offer to save a repeatable
// procedure as a skill. No extra model call -- the hint rides the turn text, the
// same way fast mode and the Phoenix contract do. Nothing is written until the
// user agrees; the destination is the existing MEMORY/knowledge/skills.md store
// that self-evolution already uses (format shared with self-evolution.js).

export const SKILL_SUGGEST_BLOCK = `
--- SKILL HINT ---
Only if THIS reply completes a multi-step job (4 or more distinct steps) that produced a procedure the user is likely to repeat, AND you have not already made this offer in this conversation: end the reply with ONE short line, e.g. "I can save this as a reusable skill; say 'save skill' if you want it." Nothing else: not a question that needs an answer, do not wait on it, never mention it otherwise.
Only after the user says yes, use memory_write on "knowledge/skills.md" with: "## Skill: [Short Title]", "Trigger: [when to use]", "Steps:" (numbered), "Example: [from this chat]". Without a yes, write nothing.
--- End Skill Hint ---
`;

// A per-chat boolean wins both ways; undefined/null inherits the app-wide setting.
export function resolveSkillSuggest(sessionConfig, settings) {
  const own = sessionConfig?.skill_extraction;
  if (own === true || own === false) return own;
  return !!settings?.factory_enable_skill_extraction;
}

export function skillSuggestBlockOrEmpty(active) {
  return active ? SKILL_SUGGEST_BLOCK : '';
}
