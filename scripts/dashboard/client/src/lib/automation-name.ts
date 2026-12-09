/** Folder ids: what `automation-graph.schema.json` allows for a type name, and a safe directory name. */
export const NAME_PATTERN = /^[a-z][a-z0-9-]*$/;

/** Why a name cannot be used, or `null`. The server (422 / 409) stays the authority; this saves the round trip. */
export function nameProblem(name: string, existing: readonly string[]): string | null {
  if (name === '') return 'Give the automation a name.';
  if (!NAME_PATTERN.test(name)) return 'Use lower-case letters, digits and hyphens, starting with a letter (it becomes the folder name).';
  if (existing.some((e) => e.toLowerCase() === name)) return `"${name}" already exists.`;
  return null;
}

/** `Inbox triage!` -> `inbox-triage`, the suggestion offered until the name is typed by hand. */
export function slugFrom(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/, '');
}
