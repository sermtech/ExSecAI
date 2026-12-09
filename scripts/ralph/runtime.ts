import { spawn } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { safeSpawn } from "../core/spawn-utils.js";

export interface RunAgentOpts {
  prompt: string;
  cwd: string;
  allowedTools?: string[];
  timeoutMs: number;
  onOutput?: (chunk: string) => void;
  modelSpec?: string;
}

export interface RunAgentResult {
  output: string;
  exitCode: number;
  durationMs: number;
}

export interface RalphRuntime {
  name: string;
  runAgent(opts: RunAgentOpts): Promise<RunAgentResult>;
}

// Resolve a modelSpec like "anthropic/claude-sonnet-4-5" to the provider-specific
// flag value ("claude-sonnet-4-5"). Returns null when no spec is provided.
export function resolveModelFlag(modelSpec: string | undefined): string | null {
  if (!modelSpec) return null;
  const slash = modelSpec.indexOf("/");
  return slash > 0 ? modelSpec.slice(slash + 1) : modelSpec;
}

// ---------------------------------------------------------------------------
// Shared subprocess helper (mirrors ralph.ts spawnAndCapture)
// ---------------------------------------------------------------------------

export function spawnCapture(
  cmd: string,
  args: string[],
  cwd: string,
  timeout: number,
  onOutput?: (chunk: string) => void,
  stdin?: string,
): Promise<RunAgentResult> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const proc = safeSpawn(cmd, args, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        PYTHONLEGACYWINDOWSSTDIO: "utf-8",
      },
    });

    let output = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === "win32") {
        spawn("taskkill", ["/F", "/T", "/PID", String(proc.pid)], { stdio: "ignore", windowsHide: true });
      } else {
        try { process.kill(-(proc.pid!), "SIGKILL"); } catch { proc.kill(); }
      }
    }, timeout);

    const onData = (d: Buffer) => {
      const c = d.toString("utf-8");
      output += c;
      onOutput?.(c);
    };
    proc.stdout?.on("data", onData);
    proc.stderr?.on("data", onData);

    if (stdin && proc.stdin) {
      proc.stdin.write(stdin);
      proc.stdin.end();
    }

    proc.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        output: timedOut ? output + "\n[GAN] Timed out." : output,
        exitCode: timedOut ? 124 : (code ?? 1),
        durationMs: Date.now() - start,
      });
    });
    proc.on("error", reject);
  });
}

// ---------------------------------------------------------------------------
// Claude Code Runtime (claude -p with optional --allowedTools)
// ---------------------------------------------------------------------------

export class ClaudeCodeRuntime implements RalphRuntime {
  name = "claude-code";

  async runAgent(opts: RunAgentOpts): Promise<RunAgentResult> {
    const args = ["-p", "--dangerously-skip-permissions"];
    if (opts.allowedTools && opts.allowedTools.length > 0) {
      args.push("--allowedTools", opts.allowedTools.join(","));
    }
    const modelFlag = resolveModelFlag(opts.modelSpec);
    if (modelFlag) args.push("--model", modelFlag);
    return spawnCapture("claude", args, opts.cwd, opts.timeoutMs, opts.onOutput, opts.prompt);
  }
}

// ---------------------------------------------------------------------------
// Pi SDK Runtime (same pattern as PiAdapter in ralph.ts; honors opts.modelSpec
// via the same ModelRegistry + extension-provider replay used in PiAdapter)
// ---------------------------------------------------------------------------

export class PiRuntime implements RalphRuntime {
  name = "pi";
  private readonly pkgPath: string;
  private readonly projectRoot: string;

  constructor(projectRoot: string) {
    this.projectRoot = projectRoot;
    this.pkgPath = path.join(projectRoot, "node_modules", "@mariozechner", "pi-coding-agent");
  }

  async runAgent(opts: RunAgentOpts): Promise<RunAgentResult> {
    const piPkgJson = JSON.parse(fs.readFileSync(path.join(this.pkgPath, "package.json"), "utf-8"));
    const entryPoint = piPkgJson.exports?.["."]?.import || piPkgJson.main || "index.js";
    const piEntryFile = path.join(this.pkgPath, entryPoint);
    const piImportUrl = "file:///" + piEntryFile.replace(/\\/g, "/");

    let modelInit = "";
    let modelArg = "undefined";
    if (opts.modelSpec) {
      const slash = opts.modelSpec.indexOf("/");
      if (slash > 0) {
        const specProvider = opts.modelSpec.slice(0, slash);
        const specModelId = opts.modelSpec.slice(slash + 1);
        modelInit = `
import { ModelRegistry, AuthStorage, SettingsManager, DefaultResourceLoader, getAgentDir } from ${JSON.stringify(piImportUrl)};
import { join as _join } from 'path';
const _agentDir = getAgentDir();
const _auth = AuthStorage.create(_join(_agentDir, 'auth.json'));
const _reg = new ModelRegistry(_auth, _join(_agentDir, 'models.json'));
const _settings = SettingsManager.create(${JSON.stringify(this.projectRoot)}, _agentDir);
const _loader = new DefaultResourceLoader({ cwd: ${JSON.stringify(this.projectRoot)}, agentDir: _agentDir, settingsManager: _settings });
await _loader.reload();
const _ext = _loader.getExtensions();
const _provRegs = _ext.runtime?.pendingProviderRegistrations || [];
for (const { name, config } of _provRegs) {
  _reg.registerProvider(name, config);
}
const _model = _reg.find(${JSON.stringify(specProvider)}, ${JSON.stringify(specModelId)});
if (!_model) {
  process.stderr.write('ERROR: Model ' + ${JSON.stringify(specProvider)} + '/' + ${JSON.stringify(specModelId)} + ' not found in registry (including extensions). Aborting.\\n');
  process.exit(1);
}
`;
        modelArg = "_model";
      }
    }

    const hasModel = modelArg !== "undefined";
    const runnerScript = `
${modelInit}
import { createAgentSessionRuntime, createAgentSessionServices, createAgentSessionFromServices, runPrintMode, codingTools, SessionManager${hasModel ? "" : ", getAgentDir"} } from ${JSON.stringify(piImportUrl)};
import { createWriteStream } from 'fs';
const _cwd = process.cwd();
const _agentDirVal = ${hasModel ? "_agentDir" : "getAgentDir()"};
const _traceStream = createWriteStream('trace.jsonl', { flags: 'w' });
const _createRuntime = async ({ cwd, sessionManager, sessionStartEvent }) => {
  const _services = await createAgentSessionServices({
    cwd,
    agentDir: _agentDirVal,
    ${hasModel ? `authStorage: _auth,
    modelRegistry: _reg,
    settingsManager: _settings,` : ""}
  });
  const _result = await createAgentSessionFromServices({
    services: _services,
    sessionManager,
    sessionStartEvent,
    tools: codingTools,
    ${hasModel ? `model: ${modelArg},` : ""}
  });
  _result.session.subscribe(ev => _traceStream.write(JSON.stringify(ev) + '\\n'));
  return { ..._result, services: _services, diagnostics: _services.diagnostics };
};
const _runtime = await createAgentSessionRuntime(_createRuntime, {
  cwd: _cwd,
  agentDir: _agentDirVal,
  sessionManager: SessionManager.create(_cwd),
});
let _exitCode = 0;
try {
  await runPrintMode(_runtime, { mode: "text", initialMessage: ${JSON.stringify(opts.prompt)} });
} catch (e) {
  process.stderr.write(String(e));
  _exitCode = 1;
} finally {
  await new Promise(r => _traceStream.end(r));
  process.exit(_exitCode);
}
`;

    const tmpFile = path.join(opts.cwd, ".ralph-gan-pi-runner.mjs");
    fs.writeFileSync(tmpFile, runnerScript, "utf-8");
    try {
      return await spawnCapture("node", [tmpFile], opts.cwd, opts.timeoutMs, opts.onOutput);
    } finally {
      try { fs.unlinkSync(tmpFile); } catch { /* best-effort cleanup */ }
    }
  }
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function getRuntime(name: "pi" | "claude-code", projectRoot: string): RalphRuntime {
  if (name === "pi") return new PiRuntime(projectRoot);
  return new ClaudeCodeRuntime();
}
