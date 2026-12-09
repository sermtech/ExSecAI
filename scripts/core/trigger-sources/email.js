/**
 * Email trigger source -- a PULL source (we poll Gmail on an interval).
 *
 * Gmail has no native webhook (true push needs Google Cloud Pub/Sub + watch(),
 * heavy infra). Polling is the standard approach -- even n8n's Gmail Trigger
 * polls. We let Gmail do the matching via its native query language and own
 * only dedup (see trigger-parser.selectNewEvents).
 *
 * `runCli` is injected so this module is unit-testable without a real account.
 * The daemon supplies a real one that shells out to the google-all skill:
 *   google_cli.py gmail-search --account <a> --query "<q>" --max-results <n>
 * which prints {status, data:{messages:[{id,subject,from,date,snippet}]}}.
 */

/**
 * Extract the first complete JSON object from text (brace-balanced), tolerating
 * leading/trailing noise lines the CLI or extensions might emit.
 */
function extractJsonObject(text) {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(text.slice(start, i + 1)); }
        catch { return null; }
      }
    }
  }
  return null;
}

/**
 * Parse the google-all gmail-search envelope into a messages array.
 * Throws (fail-fast) on an error envelope or unparseable output.
 * @param {string} stdout
 * @returns {Array<{id,subject,from,date,snippet}>}
 */
export function parseGmailSearchOutput(stdout) {
  const env = extractJsonObject(String(stdout || ''));
  if (!env) {
    throw new Error(`gmail-search produced no parseable JSON: ${String(stdout).slice(0, 200)}`);
  }
  if (env.status === 'error') {
    throw new Error(`gmail-search failed: ${env.error || 'unknown error'}`);
  }
  const data = env.data;
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.messages)) return data.messages;
  return [];
}

/**
 * Parse the google-all store-mail-recent envelope into the change signal.
 * Throws (fail-fast) on an error envelope -- a failed store sync is never read
 * as "nothing arrived".
 * @param {string} stdout
 * @returns {{count:number, maxSeq:number}}
 */
export function parseStoreRecentOutput(stdout) {
  const env = extractJsonObject(String(stdout || ''));
  if (!env) {
    throw new Error(`store-mail-recent produced no parseable JSON: ${String(stdout).slice(0, 200)}`);
  }
  if (env.status === 'error') {
    throw new Error(`store-mail-recent failed: ${env.error || 'unknown error'}`);
  }
  const data = env.data || {};
  if (!Array.isArray(data.messages) || typeof data.max_seq !== 'number') {
    throw new Error(`store-mail-recent returned no messages/max_seq: ${String(stdout).slice(0, 200)}`);
  }
  return { count: data.messages.length, maxSeq: data.max_seq };
}

/**
 * Ask the google-all local store whether anything was stored after `afterSeq`
 * (the store syncs itself first when older than 60 s). This is the trigger's
 * change detector: the live Gmail query only runs when count > 0.
 * @param {{account:string}} config
 * @param {number} afterSeq
 * @param {{ runCli: (args:string[])=>Promise<string>|string }} deps
 * @returns {Promise<{count:number, maxSeq:number}>}
 */
export async function pollStoreSeq(config, afterSeq, { runCli }) {
  if (typeof runCli !== 'function') throw new Error('pollStoreSeq requires a runCli function');
  const stdout = await runCli([
    'store-mail-recent', '--account', config.account,
    '--after-seq', String(afterSeq), '--max', '1',
  ]);
  return parseStoreRecentOutput(stdout);
}

/**
 * Poll Gmail for messages matching the trigger's query.
 * @param {{account:string, query:string}} config
 * @param {{ runCli: (args:{account,query,maxResults})=>Promise<string>|string, maxResults?:number }} deps
 * @returns {Promise<Array>}
 */
export async function pollEmail(config, { runCli, maxResults = 25 }) {
  if (typeof runCli !== 'function') throw new Error('pollEmail requires a runCli function');
  const stdout = await runCli({ account: config.account, query: config.query, maxResults });
  return parseGmailSearchOutput(stdout);
}
