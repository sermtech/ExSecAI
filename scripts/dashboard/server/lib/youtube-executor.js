/**
 * Impure side of the /youtube feature: spawn the yt-intelligence CLI (yti.cmd)
 * for a job and post-process its output. This is the part that touches the
 * process table and the filesystem, so it is covered by live smoke rather than
 * unit tests (see youtube-parse.js for the pure, unit-tested seam).
 *
 * Security note: buildActionSpec only ever passes a CANONICAL YouTube URL
 * (https://www.youtube.com/watch?v=<11-char-id>), reconstructed from a
 * validated id -- never the raw user string. That is why launching through
 * cmd.exe /c is safe here: no user-controlled shell metacharacters reach the
 * command line.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { buildActionSpec, parseDownloadOutput, markdownToWatchSummary, transcriptTextFromJson } from './youtube-parse.js';
import { listThemes, kbNoteFilename, parseThemeSuggestion, resolveTheme } from './youtube-kb.js';
import { makeRunAgentTurn } from './run-agent-turn.js';
import { resolveChatBackendModel } from './chat-selection.js';

// summarize now fetches a plain txt transcript first (see youtube-parse.js), so
// its primary yti output is .txt like transcript/kb.
const OUTPUT_EXT = { transcript: '.txt', kb: '.txt', watch: '.json', summarize: '.txt' };

// Shared markdown summary prompt for both summarize and watch. Markdown (not
// schema-JSON) is what every backend returns reliably -- Pi's chat model
// (zen_bridge/big-pickle) emits prose, so demanding bare JSON here used to fail.
// The watch branch converts this markdown into yti's summary schema in code.
function buildSummaryPrompt(title, transcriptText, themes = []) {
  // The filing line is asked for FIRST and constrained to folders that already
  // exist. Free text would add a 25th folder to a knowledge base that already
  // has 24 where the convention said ten; an unrecognised answer is dropped by
  // resolveTheme and the user picks instead.
  const filing = themes.length
    ? [
      `Begin with one line, exactly "THEME: <choice>", choosing the best fit from:`,
      themes.join(', '),
      'If none genuinely fit, write "THEME: none". Then a blank line, then the summary.',
      '',
    ]
    : [];
  return [
    `Summarize this YouTube video transcript. Title: ${title}`,
    '',
    ...filing,
    'Write a tight TL;DR (2-3 sentences), then the key points as a short bullet list,',
    'then any concrete takeaways or action items. Markdown only, no preamble.',
    '',
    '--- TRANSCRIPT ---',
    transcriptText,
  ].join('\n');
}
/**
 * Everything the UI needs to offer a save, and nothing written to disk.
 *
 * ONE builder for both `summarize` and `kb` so the two cannot drift into
 * proposing different filenames or honouring the theme line differently.
 */
function buildProposal(job, { summary, transcript, themes, suggestedFrom }) {
  return {
    videoId: job.videoId,
    url: job.url,
    title: job.title || null,
    author: job.author || null,
    summary: summary || null,
    transcript,
    themes,
    theme: resolveTheme(parseThemeSuggestion(suggestedFrom), themes),
    filename: kbNoteFilename({ author: job.author, title: job.title, videoId: job.videoId }),
  };
}

// yti prints `  Serve:  http://localhost:<port>/<basename>.html` and the
// basename usually contains spaces, so match through to the .html on that line
// (not [^\s]) and URL-encode the result for use as an href.
const SERVED_URL_RE = /(https?:\/\/localhost:\d+\/.+\.html)/i;

// Run a cmd.exe /c command, resolving with { code, stdout, stderr }. Never
// rejects on a non-zero exit -- the caller decides what a failure means.
function runCmd(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    const comspec = process.env.ComSpec || 'cmd.exe';
    const child = spawn(comspec, ['/c', cmd, ...args], { cwd, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

// Newest file in `dir` whose mtime is >= sinceMs and whose name ends in `ext`.
function newestOutput(dir, ext, sinceMs) {
  if (!fs.existsSync(dir)) return null;
  let best = null;
  for (const name of fs.readdirSync(dir)) {
    if (!name.toLowerCase().endsWith(ext)) continue;
    const p = path.join(dir, name);
    try {
      const st = fs.statSync(p);
      if (st.isFile() && st.mtimeMs >= sinceMs - 1000 && (!best || st.mtimeMs > best.mtimeMs)) {
        best = { path: p, mtimeMs: st.mtimeMs };
      }
    } catch { /* file vanished mid-scan */ }
  }
  return best ? best.path : null;
}

/**
 * Build the default executor bound to a project. Returns an async function
 * `executor(job)` that runs the action and resolves with { resultPath, servedUrl }.
 *
 * `downloadsDir` is REQUIRED: the yti CLI's own default output dir is a
 * hardcoded repo path, so a download would land somewhere the /dl route does
 * not serve. The route passes the same dir it lists from, and we always tell
 * the CLI explicitly via --output-dir.
 */
export function makeRealExecutor(deps) {
  const { ytiPath, outputDir, knowledgeDir, projectRoot, downloadsDir, runAgentTurn, resolveBackend } = deps;
  if (!downloadsDir) throw new Error('makeRealExecutor: downloadsDir is required');
  const run = deps.runCmd || runCmd;
  fs.mkdirSync(outputDir, { recursive: true });
  const root = projectRoot || process.cwd();
  // Injectable for tests; defaults run a real agent turn / read the chat settings.
  const agentTurn = runAgentTurn || makeRunAgentTurn({ projectRoot: root });
  const backendOf = resolveBackend || (() => resolveChatBackendModel(root));

  return async function executor(job) {
    const startedMs = Date.now();

    if (job.action === 'download') {
      // Download is its own pipeline (not a buildActionSpec/txt flow): yti muxes
      // a video (or extracts an mp3 with --audio) into downloadsDir, and every
      // resolution self-hosts. The sidecar is written by the yti skill itself,
      // so skill-triggered downloads match too.
      const args = job.format === 'mp3'
        ? ['download', job.url, '--audio', '--output-dir', downloadsDir]
        : ['download', job.url, '--resolution', String(job.resolution || '480'), '--output-dir', downloadsDir];
      const dl = await run(ytiPath, args, path.dirname(ytiPath));
      if (dl.code !== 0) {
        throw new Error(`yti download exited ${dl.code}: ${(dl.stderr || dl.stdout || '').trim().slice(-500)}`);
      }
      // The CLI prints an absolute link built from its own PUBLIC_BASE_URL (a
      // fixed host); we hand the client a RELATIVE /dl link so it works from
      // LAN, Tailscale and HTTPS alike.
      const { downloadUrl: rawLink, servedName } = parseDownloadOutput(dl.stdout);
      if (!servedName) throw new Error('yti download produced no servable file link: ' + (rawLink || 'none'));
      const downloadUrl = `/dl/${encodeURIComponent(servedName)}`;
      return job.format === 'mp3'
        ? { resultPath: null, servedUrl: null, downloadUrl, servedName, format: 'mp3' }
        : { resultPath: null, servedUrl: null, downloadUrl, servedName, resolution: String(job.resolution || '480') };
    }

    const spec = buildActionSpec(job.action, { url: job.url, outputDir, ytiPath });
    const { code, stdout, stderr } = await run(spec.cmd, spec.args, path.dirname(ytiPath));
    if (code !== 0) {
      throw new Error(`yti exited ${code}: ${(stderr || stdout || '').trim().slice(-500)}`);
    }

    const resultPath = newestOutput(outputDir, OUTPUT_EXT[job.action], startedMs);
    if (!resultPath) throw new Error('yti produced no output file');

    if (job.action === 'kb') {
      // This used to write a TRANSCRIPT-ONLY note into the ROOT of
      // MEMORY/knowledge/ the instant it was clicked -- no summary, no theme, no
      // confirmation. That is how 102 loose notes came to sit beside 24 themed
      // folders. It now produces the same proposal `summarize` does, and
      // POST /kb/save is what writes, once the user has agreed where.
      const transcript = fs.readFileSync(resultPath, 'utf8').trim();
      const themes = listThemes(knowledgeDir);
      const { backend, model } = backendOf();
      let summary = null;
      let suggestedFrom = '';
      try {
        const raw = await agentTurn({ workspaceDir: root, prompt: buildSummaryPrompt(job.title || job.url, transcript, themes), model, agent: backend });
        if (raw && raw.trim()) {
          suggestedFrom = raw;
          summary = raw.replace(/^[ \t]*THEME:.*$/im, '').trim();
        }
      } catch (err) {
        // The summary is the better half of the note, but a transcript alone is
        // still worth filing, and losing it because the model was unavailable
        // would be the worse failure.
        console.warn(`[YouTube] kb: summary failed, offering the transcript alone: ${err.message}`);
      }
      return {
        resultPath, servedUrl: null, backend, model,
        kbProposal: buildProposal(job, { summary, transcript, themes, suggestedFrom }),
      };
    }

    if (job.action === 'watch') {
      // Watch = the interactive player + synced transcript AND an AI summary,
      // generated with the SAME chat-selected backend/model as summarize (never
      // yti's own AI). The markdown summary is wrapped into yti's summary schema
      // in code (markdownToWatchSummary) so build-html always gets a non-empty
      // summary and renders it above the synced transcript.
      const transcriptText = transcriptTextFromJson(JSON.parse(fs.readFileSync(resultPath, 'utf8')));
      const { backend, model } = backendOf();
      const md = await agentTurn({ workspaceDir: root, prompt: buildSummaryPrompt(job.title || job.url, transcriptText), model, agent: backend });
      if (!md || !md.trim()) throw new Error(`watch: ${backend} returned an empty summary`);
      const summaryJson = markdownToWatchSummary(md);
      const summaryPath = path.join(outputDir, `${path.parse(resultPath).name}-summary.json`);
      fs.writeFileSync(summaryPath, JSON.stringify(summaryJson), 'utf8');
      const built = await run(ytiPath, ['build-html', resultPath, '--summary-file', summaryPath, '--output-dir', outputDir], path.dirname(ytiPath));
      const m = (built.stdout + built.stderr).match(SERVED_URL_RE);
      return { resultPath, servedUrl: m ? encodeURI(m[1].trim()) : null, backend, model };
    }

    if (job.action === 'summarize') {
      // Summarize the fetched transcript with the SAME harness/model the chat
      // interface is set to (Pi or Claude Code + its model), not yti's own AI.
      const transcript = fs.readFileSync(resultPath, 'utf8').trim();
      const { backend, model } = backendOf();
      const themes = listThemes(knowledgeDir);
      const raw = await agentTurn({ workspaceDir: root, prompt: buildSummaryPrompt(job.title || job.url, transcript, themes), model, agent: backend });
      if (!raw || !raw.trim()) throw new Error(`summarize: ${backend} returned an empty summary`);
      // The filing line is an instruction to us, not part of what the user reads.
      const summary = raw.replace(/^[ \t]*THEME:.*$/im, '').trim();
      const mdPath = path.join(outputDir, `${path.parse(resultPath).name}-summary.md`);
      fs.writeFileSync(mdPath, summary + '\n', 'utf8');
      // NOTHING IS FILED HERE. The proposal goes back to the UI and the user
      // confirms the theme and the name before anything reaches the knowledge
      // base -- the rule the owner's own prompt states ("do NOT save a memory or
      // .md file unless the user asks you to"), and the rule the old kb action
      // broke by writing the instant it was clicked.
      return {
        resultPath: mdPath, servedUrl: null, backend, model,
        kbProposal: buildProposal(job, { summary, transcript, themes, suggestedFrom: raw }),
      };
    }

    return { resultPath, servedUrl: null };
  };
}
