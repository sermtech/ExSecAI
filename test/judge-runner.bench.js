/**
 * Cold-start benchmark for judge-runner's SDK boundary.
 *
 * Measures the time to: initSDKInfra() + create a fresh Pi SDK session.
 * Does NOT call the model -- no API cost incurred. This is the cold-start
 * dominant cost flagged in the plan (estimated 1-3s by inventory; budget 5s).
 *
 * Run: node --import tsx/esm test/judge-runner.bench.js
 */

import { performance } from "node:perf_hooks";

// Load the SDK init path directly so we can time it in isolation.
const piSdkAdapter = await import("../scripts/core/pi-sdk-adapter.js");
const { initSDKInfra, createAgentSession, SessionManager } = piSdkAdapter;

const projectRoot = process.cwd();

const t0 = performance.now();
const { agentDir, settingsManager, authStorage, modelRegistry, resourceLoader } =
  await initSDKInfra(projectRoot, { noSkills: true, logPrefix: "[judge-bench]" });
const tInit = performance.now() - t0;

let model = null;
const provider = settingsManager.getDefaultProvider();
const id = settingsManager.getDefaultModel();
if (provider && id) model = modelRegistry.find(provider, id);

const tSessionStart = performance.now();
const sessionManager = SessionManager.create(projectRoot);
const { session } = await createAgentSession({
  cwd: projectRoot,
  agentDir,
  model,
  tools: [],
  customTools: [],
  sessionManager,
  settingsManager,
  authStorage,
  modelRegistry,
  resourceLoader,
});
const tSession = performance.now() - tSessionStart;

const tTotal = performance.now() - t0;

console.log(JSON.stringify({
  initSDKInfra_ms: Math.round(tInit),
  createSession_ms: Math.round(tSession),
  total_cold_start_ms: Math.round(tTotal),
  resolved_model: model ? `${provider}/${id}` : "(no default model resolved)",
  budget_ms: 5000,
  under_budget: tTotal < 5000,
}, null, 2));

// Tidy up
try { session.abort?.(); } catch {}
process.exit(0);
