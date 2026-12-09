/**
 * "SM - Chain Thinker AGENTS - LM Studio" -- the most-executed workflow on the
 * owner's n8n instance (10 of the 12 retained executions), replicated in plain
 * TypeScript with no workflow engine at all.
 *
 * Source of truth for this replication: .references/wf-chain-thinker.json,
 * exported from the live instance on 2026-09-08. Prompts are copied verbatim.
 *
 * The n8n original is 13 nodes and 12 connections. The mapping is:
 *
 *   n8n node                        -> here
 *   -------------------------------    ----------------------------------------
 *   When chat message received      -> the `chatInput` function argument
 *   Improve Prompt          (chainLlm) -> step 1
 *   Write Lecture            (chainLlm) -> step 2
 *   Review, Bulletpoints    (chainLlm) -> step 3a
 *   SummaryBp               (chainLlm) -> step 3b   (parallel with 3a)
 *   Life Applications ...   (chainLlm) -> step 4    (after 3a)
 *   Merge                      (merge) -> the returned array
 *   OpenAI Chat Model 1..4, and       -> the MODEL constant in capabilities.ts
 *     OpenAI Chat Model     (x5 nodes)    (all five carry the identical string)
 *   Google Drive          (googleDrive) -> NOT CALLED. See the note at the end.
 */

import type { Capabilities } from './capabilities.ts';

export interface ChainThinkerResult {
  /** n8n "Merge" output: input 0 items, then input 1 items (append mode). */
  readonly merged: readonly string[];
  readonly lecture: string;
  readonly review: string;
  readonly summary: string;
  readonly applications: string;
}

export async function chainThinker(
  chatInput: string,
  cap: Capabilities,
): Promise<ChainThinkerResult> {
  // Improve Prompt -- reads {{ $json.chatInput }} from the trigger.
  const improved = await cap.llm(
    'improve-prompt',
    `Considering the user's prompt:"${chatInput}"\n` +
      'Rewrite the prompt in a more completed way.\n' +
      'Act as a prompt engineer specialized in Theological and Argumentative writing.\n' +
      'Improve the prompt to include actions that would make a better lecture.\n' +
      'Think step by step.\n' +
      'Consider examples of great preachers in the past and add short snippets of their ' +
      'arguments and illustrations so that other llms will use this improved prompt more effectively.\n' +
      'Only output the improved prompt, with no introduction.\n',
  );

  // Write Lecture -- text is {{ $json.text }}; the system message is a separate field.
  const lecture = await cap.llm('write-lecture', `Output in markdown format\n\n${improved}`);

  // Write Lecture fans out to Review and SummaryBp. n8n runs these as independent
  // branches; Promise.all is the same thing without a canvas.
  const [review, summary] = await Promise.all([
    cap.llm(
      'review-bulletpoints',
      `Please review the following lecture: ${lecture}\n` +
        'Check for thoroughness and logic.\n' +
        'Copy the lecture but add a sketch with the key bulletpoints and Bible passages ' +
        'for easy referencing while preaching.\n' +
        'Also, review and reformat the lecture to an accessible language is used.',
    ),
    cap.llm(
      'summary-bulletpoints',
      `Please give me a one paragraph summary of this lecture:${lecture}\n` +
        'Furthermore, please give me just bulletpoints of each main section of the lecture, ' +
        'with the appropriate bible verses.\n' +
        'Output everything in Markdown format',
    ),
  ]);

  // Life Applications runs after Review, not after Write Lecture.
  const applications = await cap.llm(
    'life-applications',
    `Considering the lecture: ${review}\n` +
      "Please write life applications that are relatable at each one of the Erik Erikson's " +
      'developmental stages. Each stage has their own tasks, fears, and aspirations. ' +
      "I'd like to have lecture applications for each of those.\n" +
      'Output in markdown format.',
  );

  // Merge: input 0 receives Write Lecture and Review; input 1 receives SummaryBp
  // and Life Applications. Default append mode emits input 0 then input 1.
  const merged = [lecture, review, summary, applications];

  // The Google Drive node ("createFromText", named from the chat input) exists in
  // the n8n workflow but has NO incoming connection, and Merge has no outgoing
  // connection. So the original produces four documents and saves none of them.
  // Replicated faithfully: `chainThinker` itself writes nothing, and
  // `chain-thinker.test.ts` asserts that. Call `saveResult` to wire it up.
  return { merged, lecture, review, summary, applications };
}

/**
 * The Google Drive node, reconnected -- and pointed at a local Markdown file
 * instead of Drive, so the spike still contacts no external account.
 *
 * This is the one deliberate deviation from the n8n original. In n8n this edge
 * does not exist, which is why that workflow produces nothing.
 */
export async function saveResult(
  chatInput: string,
  result: ChainThinkerResult,
  cap: Capabilities,
  runId: string,
): Promise<string> {
  const name = `${runId}-${slug(chatInput)}.md`;

  const content = [
    `# ${chatInput}`,
    '',
    `Generated by the plain-TypeScript replication of n8n workflow FJzkpHXx9m66eEAo.`,
    '',
    '## Lecture (Write Lecture)',
    '',
    result.lecture,
    '',
    '## Review and bulletpoints (Review, Bulletpoints)',
    '',
    result.review,
    '',
    '## Summary (SummaryBp)',
    '',
    result.summary,
    '',
    "## Life applications (Life Applications Erikson's)",
    '',
    result.applications,
    '',
  ].join('\n');

  // Key derived from the automation, the trigger identity, and a stable step id --
  // never from an attempt number, so a retry cannot write a second document.
  await cap.writeFile({
    stepId: 'save-result',
    name,
    content,
    idempotencyKey: `wf:chain-thinker|trigger:${runId}|step:save-result`,
  });

  return name;
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
}
