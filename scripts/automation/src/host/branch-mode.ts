/**
 * What a branch's MODE implies: which spec file its engine reads, and which
 * `createLoop` field that spec's content must arrive in.
 *
 * One definition site, because both bodies need it and had started to diverge:
 * `gate-body.ts` needed the spec FILENAME to write remediation into, and
 * `ralph-body.ts` needs the same filename plus the content field to create a
 * loop at all. Two private copies of "goal mode reads goal.md" is how one of
 * them ends up writing to a file nobody reads.
 *
 * Derived from `workflow-utils.js:75-130` and cited, per the one-way rule.
 */

/** `workflow-utils.js:75`. */
export const BRANCH_MODES = ['prd', 'goal', 'evolve', 'gan'] as const;
export type BranchMode = (typeof BRANCH_MODES)[number];

/**
 * `workflow-utils.js#BRANCH_MODE_SPEC_FILE:82-87`. Follows RalphLoopService's
 * own conventions: `_createGoalLoop` writes `goal.md`, `_createEvolveLoop`
 * writes `evolve.md`, and prd and gan both use the PRD.
 */
const SPEC_FILE: Readonly<Record<BranchMode, string>> = {
  prd: 'prd.md',
  gan: 'prd.md',
  goal: 'goal.md',
  evolve: 'evolve.md',
};

/**
 * `workflow-utils.js#BRANCH_MODE_CONTENT_FIELD:90-95`. The `createLoop` field a
 * mode's spec content must be passed as -- and it is REQUIRED: every
 * `_create*Loop` refuses without it (`ralph-loop-service.js:522, 614`).
 */
const CONTENT_FIELD: Readonly<Record<BranchMode, string>> = {
  prd: 'prdContent',
  gan: 'prdContent',
  goal: 'goalContent',
  evolve: 'evolveContent',
};

/**
 * `workflow-utils.js#resolveBranchMode:108`. ABSENT MEANS `prd`, so every
 * `workflow.json` written before the field existed behaves exactly as it did.
 * An unknown value THROWS rather than defaulting, so a typo is reported instead
 * of quietly running the wrong engine.
 */
export function resolveBranchMode(branch: { readonly id?: string; readonly mode?: string }): BranchMode {
  const mode = branch?.mode || 'prd';
  if (!(BRANCH_MODES as readonly string[]).includes(mode)) {
    throw new Error(
      `Branch "${branch?.id ?? '(unnamed)'}" has unsupported mode "${mode}" ` +
        `(expected one of: ${BRANCH_MODES.join(', ')})`,
    );
  }
  return mode as BranchMode;
}

/**
 * `workflow-utils.js#branchSpecFileName:126`. prd/gan honour an explicit
 * `prdFile`, which `workflow.json` stores WORKFLOW-relative
 * (`branches/branch-1a/prd.md`), so only the basename is used; goal and evolve
 * are fixed by RalphLoopService's conventions.
 */
export function branchSpecFileName(branch: { readonly id?: string; readonly mode?: string; readonly prdFile?: string }): string {
  const mode = resolveBranchMode(branch);
  if (mode === 'goal' || mode === 'evolve') return SPEC_FILE[mode];
  const explicit = branch.prdFile;
  return explicit ? explicit.split(/[\\/]/).pop()! : SPEC_FILE.prd;
}

/** The `createLoop` key this branch's spec content must be passed under. */
export function branchContentField(branch: { readonly id?: string; readonly mode?: string }): string {
  return CONTENT_FIELD[resolveBranchMode(branch)];
}
