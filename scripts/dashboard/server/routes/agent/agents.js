import { Router } from 'express';
import fsp from 'fs/promises';
import path from 'path';
import { atomicWrite, readAdvancedSettingsAsync } from '../../../../core/file-ops.js';
import { parseAgentFile } from '../../../../core/agent-file.js';
import { newAgentMemoryText } from '../../../../core/agent-memory.js';
import { notFound, withErrorHandler, handleServiceError } from '../../lib/route-helpers.js';
import { sendDownload } from '../../lib/file-content-route.js';
import {
  resolveAgentRootsAsync,
  resolveSkillRoots,
  listSkillsFromRootsAsync,
  listAgentsFromRootsAsync,
  createCatalogCache,
  createFileZip,
  streamZip,
} from '../../../../core/skill-agent-catalog.js';
import { quarantineAgent, restoreAgent, permanentlyDeleteAgent, listTrash } from '../../../../core/skill-agent-trash.js';
import { resolveExpertProfile } from '../../../../core/expert-profile.js';
import { agentFile, memoryFile, memoryDir as packMemoryDir, packDir, oldFlatRoleFile, checkPack, skillDir, skillFile } from '../../../../core/agent-pack.js';
import { listOwnSkills } from '../../../../core/agent-skills.js';
import { skillSummary, approvedSkillText } from '../../../../core/agent-skill-file.js';
import { withMemoryLock } from '../../../../core/memory-scoped-write.js';
import { dateStamp } from '../../../../core/memory-edit.js';
import { isPlainSegment } from '../../../../core/safe-path.js';
import { validatePack, slugProblem } from '../../../../core/agent-pack-validate.js';
import { parseInsights } from '../../../../supervisor/self-evolution.js';
import { wakeState, pauseWake, playWake } from '../../../../core/agent-wake-pause.js';
import { prepareRunNow, settleRunNow, runNowStates } from '../../../../core/agent-run-now.js';

/**
 * REST API for managing agents.
 * App agents are pack folders `AGENTS/<slug>/agent.md` (editable; format in
 * docs/architecture/agent-pack.md). Global "agents" are Claude Code plugin agents
 * (and Pi global agents), surfaced read-only for download (`external`). App agent
 * id === name (the slug); global agent id === `<source>:<name>`.
 *
 * `memoryDir`, `projectRoot` and `skillsDirs` are REQUIRED: without them
 * `GET /:name/insights` and the findings (which check the listed skills against the
 * installed ones and the body against `agent_role_max_chars`) would still mount and
 * then fail the first time someone opened an expert page, turning a wiring mistake
 * into something a person finds instead of the process that made it.
 *
 * `onAgentsChanged` (optional, async) runs after every successful create, update, delete and
 * restore: the dashboard passes the wake-task sync (core/agent-wake-sync.js) and the scheduler
 * reload. A throw is the route's 500; nothing swallows it. Tests of other surfaces omit it.
 *
 * `tasksDir` (optional; the wake routes answer 501 without it) is TASKS/. `onWakeChanged(names)`
 * (optional, async) runs after a pause or play changed those wake task files: the dashboard reloads
 * the scheduler for each and the trigger daemon.
 *
 * `startWakeRun(taskName, { onClose, onError })` (optional; "Run now" answers 501 without it) starts
 * the supervisor for ONE task: the dashboard passes lib/task-trigger.js#spawnSupervisorForTask. Run now
 * writes its own one-off task (core/agent-run-now.js) and never touches a scheduled wake task.
 *
 * Findings are `{ level: 'error'|'warning', file, where, message }` from
 * core/agent-pack.js#checkPack; a write with any error finding is refused (400) and
 * nothing is written.
 */
export default function agentsRouter(agentsDir, { homedir, configDir, memoryDir, projectRoot, skillsDirs, onAgentsChanged, tasksDir, onWakeChanged, startWakeRun } = {}) {
  if (!memoryDir) throw new Error('agentsRouter requires memoryDir (MEMORY/) for the expert insights endpoint');
  if (!projectRoot) throw new Error('agentsRouter requires projectRoot to read CONFIG/advanced-settings.json');
  if (!Array.isArray(skillsDirs)) throw new Error('agentsRouter requires skillsDirs (array) to check the skills an agent lists');

  const router = Router();
  const trashLog = () => path.join(configDir || '.', 'skill-trash.jsonl');
  // One listing per router, read off the request path. Roots are re-resolved on
  // every load so a newly installed plugin's agents appear. Every route that
  // changes the set of agents or a description calls cache.invalidate() after
  // its write.
  const cache = createCatalogCache({
    load: async () => listAgentsFromRootsAsync(await resolveAgentRootsAsync({ agentsDir, homedir })),
  });
  const findAgent = async (id) => {
    if (!id || typeof id !== 'string') return null;
    return (await cache.get()).find(a => a.id === id) || null;
  };

  /** `agent_role_max_chars`, read per request without synchronous fs (test/skill-agent-catalog-cache.test.js). */
  async function maxBodyChars() {
    return (await readAdvancedSettingsAsync(projectRoot)).agent_role_max_chars;
  }

  /** The limits every finding is checked against, read per request so a new skill or setting counts at once. */
  async function packLimits() {
    const skills = await listSkillsFromRootsAsync(resolveSkillRoots({ appSkillDirs: skillsDirs, homedir }));
    return {
      availableSkills: skills.map(sk => sk.name),
      maxBodyChars: await maxBodyChars(),
    };
  }

  /** After a pack was added, changed, removed or restored: drop the cached listing, then tell the dashboard. */
  async function packsChanged() {
    cache.invalidate();
    if (onAgentsChanged) await onAgentsChanged();
  }

  const hasError = (findings) => findings.some(f => f.level === 'error');

  /**
   * Validate raw agent.md text for `slug`. Returns the findings (warnings only) when it may
   * be written; otherwise sends the 400 itself and returns null.
   */
  async function validateOrRefuse(res, slug, content) {
    if (typeof content !== 'string') {
      res.status(400).json({ error: 'content (the agent.md text) required', findings: [] });
      return null;
    }
    const findings = validatePack({ slug, agentText: content, ...(await packLimits()) });
    if (hasError(findings)) {
      res.status(400).json({ error: 'agent.md has errors; nothing was written', findings });
      return null;
    }
    return findings;
  }

  // Wake-ups: pause and resume (core/agent-wake-pause.js). Declared before '/:name'. Play restores
  // each task's recorded status and never spawns a supervisor. 501 when `tasksDir` was not wired.
  const wakeWired = (res) => {
    if (tasksDir) return true;
    res.status(501).json({ error: 'Wake pause is not wired (agentsRouter has no tasksDir)' });
    return false;
  };
  /** Run a pause/play, tell the scheduler and trigger daemon which tasks changed, answer with the result. */
  async function wakeChange(res, act) {
    try {
      const result = await act();
      if (onWakeChanged && result.changed.length) await onWakeChanged(result.changed);
      res.json({ ok: true, ...result });
    } catch (err) {
      handleServiceError(res, err);
    }
  }

  router.get('/wake-state', withErrorHandler('read wake state', async (req, res) => {
    if (!wakeWired(res)) return;
    res.json(await wakeState(tasksDir, agentsDir)); // with each agent's real last run (runs/INDEX.md)
  }));
  router.post('/wake/pause-all', withErrorHandler('pause all wake-ups', async (req, res) => {
    if (wakeWired(res)) await wakeChange(res, () => pauseWake(tasksDir));
  }));
  router.post('/wake/play-all', withErrorHandler('resume all wake-ups', async (req, res) => {
    if (wakeWired(res)) await wakeChange(res, () => playWake(tasksDir));
  }));
  router.post('/:name/wake/pause', withErrorHandler('pause wake-ups', async (req, res) => {
    if (wakeWired(res)) await wakeChange(res, () => pauseWake(tasksDir, req.params.name));
  }));
  router.post('/:name/wake/play', withErrorHandler('resume wake-ups', async (req, res) => {
    if (wakeWired(res)) await wakeChange(res, () => playWake(tasksDir, req.params.name));
  }));

  // Run now: ONE wake run, as its own one-off task (core/agent-run-now.js), born Queued -- a status
  // only `supervisor --task=` accepts. Works while the agent is paused and writes none of its
  // scheduled tasks, so the scheduler is not told anything. Requests are served one at a time per agent.
  router.get('/run-now-state', withErrorHandler('read run-now state', async (req, res) => {
    if (!wakeWired(res)) return;
    res.json(await runNowStates({ tasksDir, memoryDir, now: new Date() }));
  }));
  router.post('/:name/wake/run-now', withErrorHandler('run agent now', async (req, res) => {
    if (!wakeWired(res)) return;
    if (!startWakeRun) return res.status(501).json({ error: 'Run now is not wired (agentsRouter has no startWakeRun)' });
    const slug = req.params.name;
    let taskName;
    try {
      ({ taskName } = await prepareRunNow({ tasksDir, agentsDir, memoryDir, slug, now: new Date() }));
    } catch (err) {
      return handleServiceError(res, err);
    }
    // Settled on every exit of the supervisor: a task it never took (still Queued) or left
    // In Progress with no live lock (it died) becomes Cancelled, so the card stops saying
    // "Running now" and the next Run now is not refused. A task that ran is left alone.
    const settle = (reason) => settleRunNow({ tasksDir, memoryDir }, slug, reason)
      .catch((err) => console.error(`[Agents API] could not settle ${taskName}:`, err.message));
    try {
      startWakeRun(taskName, {
        onClose: (code) => settle(`the supervisor exited (code ${code}) without running it`),
        onError: (err) => settle(`the supervisor could not start (${err.message})`),
      });
    } catch (err) {
      await settle(`the supervisor could not start (${err.message})`);
      return res.status(500).json({ error: `Run now could not start: ${err.message}` });
    }
    res.status(202).json({ started: true, task: taskName });
  }));

  router.get('/', withErrorHandler('list agents', async (req, res) => {
    const agents = await cache.get();
    const limits = await packLimits();
    res.json(await Promise.all(agents.map(async a => ({
      name: a.name,
      id: a.id,
      role: (a.oneLiner || '').split('\n')[0],
      fileName: a.fileName,
      source: a.source,
      editable: a.editable,
      external: a.external,
      findings: a.external ? [] : await checkPack(agentsDir, a.name, limits),
    }))));
  }));

  // List quarantined (soft-deleted) agents. Declared before '/:name'.
  router.get('/trash', withErrorHandler('list agent trash', (req, res) => {
    res.json({ items: listTrash(trashLog()).filter(r => r.kind === 'agent') });
  }));

  // Download every agent .md as one zip (App packs as `App__<slug>.md`). Declared before '/:name'.
  router.get('/download-all', withErrorHandler('download all agents', async (req, res) => {
    const files = (await cache.get()).map(a => ({
      abs: a.absFile,
      name: `${a.source.replace(/[^A-Za-z0-9._-]/g, '_')}__${a.name}.md`,
    }));
    streamZip(res, createFileZip(files), 'agents.zip');
  }));

  router.get('/:name/download', withErrorHandler('download agent', async (req, res) => {
    const agent = await findAgent(req.params.name);
    if (!agent) return notFound(res, 'Agent');
    sendDownload(res, agent.absFile, `${agent.name}.md`);
  }));

  // Insights attributed to one expert, plus how many predate attribution.
  // Declared before '/:name' is unnecessary (two segments), but kept beside the
  // other expert-page route it serves.
  router.get('/:name/insights', withErrorHandler('read agent insights', async (req, res) => {
    const agent = await findAgent(req.params.name);
    if (!agent) return notFound(res, 'Agent');

    const all = parseInsights(memoryDir);
    // `agent === null` means the section carries no `- Agent:` line. That is
    // every insight written before attribution existed, and reporting the count
    // is what keeps an empty list honest instead of looking broken.
    res.json({
      agent: agent.name,
      insights: all.filter(i => i.agent === agent.name),
      unattributedCount: all.filter(i => i.agent === null).length,
      totalCount: all.length,
    });
  }));

  /** Files under `dir`, as sorted forward-slash paths relative to it; a missing folder is none. */
  async function filesUnder(dir, prefix = '') {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
    const out = [];
    for (const d of entries) {
      if (d.isDirectory()) out.push(...await filesUnder(path.join(dir, d.name), `${prefix}${d.name}/`));
      else if (d.isFile()) out.push(prefix + d.name);
    }
    return out.sort();
  }

  // "Open memory": the pack's MEMORY.md and the names of its MEMORY/ topic files, READ ONLY (the
  // agent writes its memory, through memory_write). A private agent is served too: this is the
  // owner's own app. Its text goes to the response only -- never to a log, never to the search index,
  // and `Cache-Control: no-store` keeps it out of the browser's and any proxy's cache.
  router.get('/:name/memory', withErrorHandler('read agent memory', async (req, res) => {
    const agent = await findAgent(req.params.name);
    if (!agent || !agent.editable) return notFound(res, 'Agent');
    let memory;
    try {
      memory = await fsp.readFile(memoryFile(agentsDir, agent.name), 'utf8');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      return res.status(404).json({ error: `AGENTS/${agent.name}/MEMORY.md does not exist` });
    }
    const { frontmatter } = parseAgentFile(await fsp.readFile(agent.absFile, 'utf8'));
    res.set('Cache-Control', 'no-store');
    res.json({
      agent: agent.name,
      private: frontmatter.private === 'true',
      memory,
      topics: await filesUnder(packMemoryDir(agentsDir, agent.name)),
    });
  }));

  // The agent's OWN skills (AGENTS/<slug>/skills/<name>/SKILL.md). The agent proposes one
  // (memory_write op propose_skill); only the owner approves or rejects it, here.
  router.get('/:name/skills', withErrorHandler('list agent skills', async (req, res) => {
    const agent = await findAgent(req.params.name);
    if (!agent || !agent.editable) return notFound(res, 'Agent');
    res.json({ agent: agent.name, skills: await listOwnSkills(agentsDir, agent.name) });
  }));

  /**
   * Run `act(summary, text)` on one own skill under the agent's memory lock (the lock propose_skill
   * holds, so a re-proposal cannot slip in between the read and the write). Sends the 404 itself
   * when the agent or the skill is missing and returns undefined.
   */
  async function withOwnSkill(req, res, act) {
    const agent = await findAgent(req.params.name);
    if (!agent || !agent.editable) return notFound(res, 'Agent');
    const name = req.params.skill;
    if (!isPlainSegment(name)) return notFound(res, 'Skill');
    return withMemoryLock(memoryFile(agentsDir, agent.name), async () => {
      let text;
      try {
        text = await fsp.readFile(skillFile(agentsDir, agent.name, name), 'utf8');
      } catch (e) {
        if (e.code === 'ENOENT') return notFound(res, 'Skill');
        throw e;
      }
      return act(agent.name, name, text);
    });
  }

  router.post('/:name/skills/:skill/approve', withErrorHandler('approve agent skill', (req, res) => withOwnSkill(req, res, async (slug, name, text) => {
    const summary = skillSummary(name, text);
    if (summary.status === 'approved') return res.status(409).json({ error: `Skill "${name}" is already approved` });
    if (summary.problems.length) return res.status(400).json({ error: `Skill "${name}" is not valid: ${summary.problems.join('; ')}`, problems: summary.problems });
    const approved = dateStamp(new Date());
    atomicWrite(skillFile(agentsDir, slug, name), approvedSkillText(text, approved));
    res.json({ name, status: 'approved', approved });
  })));

  // Reject removes only that skill's folder; an approved skill is not rejected, it is removed by hand.
  router.post('/:name/skills/:skill/reject', withErrorHandler('reject agent skill', (req, res) => withOwnSkill(req, res, async (slug, name, text) => {
    if (skillSummary(name, text).status === 'approved') return res.status(409).json({ error: `Skill "${name}" is approved; only a proposal can be rejected` });
    await fsp.rm(skillDir(agentsDir, slug, name), { recursive: true });
    res.json({ ok: true, rejected: name });
  })));

  router.get('/:name', withErrorHandler('read agent', async (req, res) => {
    const agent = await findAgent(req.params.name);
    if (!agent) return notFound(res, 'Agent');
    const content = await fsp.readFile(agent.absFile, 'utf8');
    const base = { name: agent.name, content, source: agent.source, editable: agent.editable, external: agent.external };
    if (agent.external) return res.json({ ...base, findings: [], profile: null, profileError: null });
    const findings = await checkPack(agentsDir, agent.name, await packLimits());
    // A structurally invalid agent is a fact the page exists to show. A 500
    // here would blank the whole drill-down over one bad frontmatter field.
    try {
      res.json({ ...base, findings, profile: resolveExpertProfile(agentsDir, agent.name), profileError: null });
    } catch (err) {
      res.json({ ...base, findings, profile: null, profileError: { field: null, message: err.message } });
    }
  }));

  router.post('/', withErrorHandler('create agent', async (req, res) => {
    const { name, content } = req.body;
    const problem = slugProblem(name);
    if (problem) return res.status(400).json({ error: problem });
    const exists = (p) => fsp.access(p).then(() => true, () => false);
    if (await exists(packDir(agentsDir, name)) || await exists(oldFlatRoleFile(agentsDir, name))) {
      return res.status(409).json({ error: 'Agent exists' });
    }
    const findings = await validateOrRefuse(res, name, content);
    if (!findings) return;

    await fsp.mkdir(packDir(agentsDir, name), { recursive: true });
    atomicWrite(agentFile(agentsDir, name), content);
    atomicWrite(memoryFile(agentsDir, name),
      newAgentMemoryText(name, parseAgentFile(content).frontmatter.description, new Date().toISOString().slice(0, 10)));
    await packsChanged();
    res.status(201).json({ name, findings });
  }));

  router.put('/:name', withErrorHandler('update agent', async (req, res) => {
    const agent = await findAgent(req.params.name);
    if (!agent) return notFound(res, 'Agent');
    if (!agent.editable) return res.status(403).json({ error: 'Global agents are read-only' });

    const findings = await validateOrRefuse(res, agent.name, req.body.content);
    if (!findings) return;

    atomicWrite(agent.absFile, req.body.content);
    await packsChanged();
    res.json({ name: agent.name, findings });
  }));

  // Soft-delete: move the agent pack folder to AGENTS_DELETED/ (reversible) instead of
  // removing it.
  router.delete('/:name', withErrorHandler('delete agent', async (req, res) => {
    const agent = await findAgent(req.params.name);
    if (!agent) return notFound(res, 'Agent');
    if (!agent.editable) return res.status(403).json({ error: 'Global agents are read-only' });
    quarantineAgent({ agentsDir, name: agent.name, trashLog: trashLog() });
    await packsChanged();
    res.json({ ok: true, trashed: agent.name });
  }));

  router.post('/:name/restore', withErrorHandler('restore agent', async (req, res) => {
    const name = req.params.name.replace(/\.md$/, '');
    const result = restoreAgent({ agentsDir, name, trashLog: trashLog() });
    await packsChanged();
    res.json({ ok: true, ...result });
  }));

  router.delete('/:name/delete-permanent', withErrorHandler('permanently delete agent', (req, res) => {
    const name = req.params.name.replace(/\.md$/, '');
    const result = permanentlyDeleteAgent({ agentsDir, name, trashLog: trashLog() });
    cache.invalidate();
    res.json({ ok: true, ...result });
  }));

  return router;
}
