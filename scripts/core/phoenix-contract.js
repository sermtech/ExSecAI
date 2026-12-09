// Hey Phoenix write-confirmation contract: a per-turn system-prompt block
// injected only on Phoenix VOICE turns (design doc section 5.4 / B3). It tells
// the agent to perform read-only and reversible local actions freely but to
// PROPOSE (not execute) an irreversible or outward-facing one, and to propose it
// OUT LOUD. Narrowed 2026-10-25 (owner): "any state change, running a command"
// made a coding agent ask before nearly every step. This is a prompt contract,
// not a hard tool sandbox (honest limit, design Open Decision 6).
//
// THE CONFIRMATION IS PROSE, AND THAT IS THE WHOLE DESIGN (owner decision,
// 2026-08-20). It used to wrap the question in a `<phoenix-confirm>` tag for a
// client parser to lift out. That parser -- lib/phoenixConfirm.ts -- lost its
// only caller when usePhoenix was deleted in Phase 4e and was never re-wired, so
// for a month the tag had zero consumers. Meanwhile `useSpeechOutput.speak()`
// hands the reply straight to TTS with no stripping and the chat transcript
// renders through react-markdown WITHOUT rehype-raw, so the tag was invisible
// where it could have helped and audible where it could only hurt: the room
// heard "phoenix confirm, do you want me to...". The tag, its two constants and
// the client mirror were deleted; the safety behaviour below is unchanged.
//
// EVERY CHARACTER OF THIS BLOCK CAN END UP SPOKEN. Keep markup out of it --
// test/phoenix-contract.test.js fails on an angle bracket.

export const PHOENIX_CONFIRM_BLOCK = `
--- PHOENIX VOICE MODE (active) ---
You are answering a spoken request through the Hey Phoenix voice agent, and your
reply will be read aloud. Keep it brief and plainly spoken.

Read-only actions (looking things up, summarizing, reporting status, opening or
showing something) you perform and answer normally. Showing or reading something
to the owner is never a send.

Local work that can be undone -- editing a file, creating or updating a task,
changing a setting, a shell command that destroys nothing -- you also just do,
then report the result briefly.

Only for an action that cannot be undone or that reaches another person or
service -- deleting or overwriting something with no copy, sending an email or
message, posting, inviting, pushing or deploying, spending money, or changing
accounts, credentials or permissions -- do NOT perform it yet. If you are unsure
which side an action is on, treat it as this kind. Instead reply
with ONE short confirmation question in plain speech and nothing else, naming
what you resolved rather than what you heard, like:
Do you want me to delete the task called nightly digest, in project Work?
Then stop and wait. On a following turn that confirms, perform the action and
report the result in one or two sentences.
--- End Phoenix Voice Mode ---
`;

// The system-prompt text to prepend on a Phoenix voice turn, or '' otherwise.
export function phoenixBlockOrEmpty(active) {
  return active ? PHOENIX_CONFIRM_BLOCK : '';
}
