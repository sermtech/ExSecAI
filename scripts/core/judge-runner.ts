/**
 * Pi-native judge primitive. Spawns a fresh Pi SDK session (same model as worker
 * by default) and evaluates whether a task has met its success criteria.
 *
 * Always resolves with a Verdict. Never throws on timeout, abort, malformed
 * output, or SDK errors -- the loop that calls this must always get back a
 * shape it can act on. Caller accumulates `cost`/`tokens` into checkpoint.
 *
 * Test seam: `__setCreateSessionForTests` swaps the SDK boundary so unit tests
 * exercise the real timeout/abort/cost wiring around a fake session.
 */

// @ts-ignore - JS module without type declarations
import * as piSdkAdapter from "./pi-sdk-adapter.js";
// @ts-ignore - JS module without type declarations
import { estimateCost } from "./cost-tracking.js";

const { initSDKInfra, createAgentSession, SessionManager }: any =
  piSdkAdapter as any;

export interface Verdict {
  pass: boolean;
  reasoning: string;
  cost: number;
  tokens: { input: number; output: number };
  durationMs: number;
}

export interface EvaluateArgs {
  criteria: string[];
  taskContent: string;
  workingState: string;
  lastAssistantText: string;
  modelId: string | null;
  projectRoot: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

interface SessionLike {
  prompt: (text: string) => Promise<void>;
  abort?: () => void;
  subscribe?: (cb: (event: any) => void) => void;
  getSessionStats?: () =>
    | { cost?: number; tokens?: { input?: number; output?: number } }
    | undefined;
}

interface CreateSessionCtx {
  projectRoot: string;
  modelId: string | null;
}

type CreateSessionFn = (ctx: CreateSessionCtx) => Promise<SessionLike>;

const DEFAULT_TIMEOUT_MS = 90_000;

let _createSessionOverride: CreateSessionFn | null = null;

/** TEST-ONLY: replace the SDK boundary. Pass null to restore the real Pi path. */
export function __setCreateSessionForTests(fn: CreateSessionFn | null): void {
  _createSessionOverride = fn;
}

export function buildJudgePrompt(args: {
  criteria: string[];
  taskContent: string;
  workingState: string;
  lastAssistantText: string;
}): string {
  const { criteria, taskContent, workingState, lastAssistantText } = args;
  const lines: string[] = [
    "You are a strict reviewer evaluating whether an AI agent has completed a task correctly.",
    "Be terse and direct.",
    "",
  ];
  if (criteria.length > 0) {
    lines.push("## Success Criteria");
    for (const c of criteria) lines.push(`- ${c}`);
    lines.push("");
  }
  if (taskContent && taskContent.trim()) {
    lines.push("## Task");
    lines.push(taskContent.trim().slice(0, 4000));
    lines.push("");
  }
  if (workingState && workingState.trim()) {
    lines.push("## Working state (compact memory across iterations)");
    lines.push(workingState.trim().slice(0, 4000));
    lines.push("");
  }
  if (lastAssistantText && lastAssistantText.trim()) {
    lines.push("## Latest assistant output (last 2000 chars)");
    lines.push(lastAssistantText.trim().slice(-2000));
    lines.push("");
  }
  lines.push(
    "## Instructions",
    criteria.length > 0
      ? "Evaluate whether ALL success criteria are met."
      : "Evaluate whether the task is complete based on the latest output and working state.",
    "Respond with EXACTLY one of these two formats on the first line; nothing else:",
    "",
    "PASS: <one-line explanation>",
    "FAIL: <one-line explanation of what is not met>",
  );
  return lines.join("\n");
}

export function parseJudgeResponse(response: string): {
  pass: boolean;
  reasoning: string;
} {
  const trimmed = response.trim();
  if (trimmed.startsWith("PASS:")) {
    return { pass: true, reasoning: trimmed.slice(5).trim() };
  }
  if (trimmed.startsWith("FAIL:")) {
    return { pass: false, reasoning: trimmed.slice(5).trim() };
  }
  return {
    pass: false,
    reasoning:
      "Judge response did not match expected PASS/FAIL format: " +
      trimmed.slice(0, 200),
  };
}

/**
 * Evaluate a task against its success criteria using a fresh Pi-native session.
 * Always resolves; never throws.
 */
export async function evaluate(args: EvaluateArgs): Promise<Verdict> {
  const started = Date.now();
  const timeoutMs = args.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const prompt = buildJudgePrompt(args);

  if (args.signal?.aborted) {
    return finalize(
      { pass: false, reasoning: "judge aborted before start" },
      started,
    );
  }

  const createSession = _createSessionOverride ?? defaultCreateSession;

  let aborted = false;
  let timedOut = false;
  let session: SessionLike | null = null;

  const onAbort = () => {
    aborted = true;
    try { session?.abort?.(); } catch { /* ignore */ }
  };
  if (args.signal) args.signal.addEventListener("abort", onAbort, { once: true });

  const timer = setTimeout(() => {
    timedOut = true;
    try { session?.abort?.(); } catch { /* ignore */ }
  }, timeoutMs);

  try {
    session = await createSession({
      projectRoot: args.projectRoot,
      modelId: args.modelId,
    });

    let lastText = "";
    session.subscribe?.((event: any) => {
      try {
        if (event?.type === "agent_end") {
          const msgs = event.messages || [];
          const last = msgs[msgs.length - 1];
          if (last && last.role === "assistant") {
            lastText = (last.content || [])
              .map((c: any) => (c && c.type === "text" ? c.text : ""))
              .join("");
          }
        }
      } catch { /* never let subscribe crash */ }
    });

    await session.prompt(prompt);

    if (timedOut) {
      return finalize(
        { pass: false, reasoning: "judge timeout" },
        started,
      );
    }
    if (aborted) {
      return finalize(
        { pass: false, reasoning: "judge aborted" },
        started,
      );
    }

    const { cost, tokens } = readUsage(session, args.modelId);
    const parsed = parseJudgeResponse(lastText);
    return finalize(
      { pass: parsed.pass, reasoning: parsed.reasoning, cost, tokens },
      started,
    );
  } catch (err: unknown) {
    if (timedOut) {
      return finalize(
        { pass: false, reasoning: "judge timeout" },
        started,
      );
    }
    if (aborted) {
      return finalize(
        { pass: false, reasoning: "judge aborted" },
        started,
      );
    }
    const msg =
      err && (err as Error).message ? (err as Error).message : String(err);
    return finalize(
      { pass: false, reasoning: "judge error: " + msg.slice(0, 300) },
      started,
    );
  } finally {
    clearTimeout(timer);
    if (args.signal) args.signal.removeEventListener("abort", onAbort);
  }
}

function finalize(
  partial: Partial<Verdict> & { pass: boolean; reasoning: string },
  started: number,
): Verdict {
  return {
    pass: partial.pass,
    reasoning: partial.reasoning,
    cost: partial.cost ?? 0,
    tokens: partial.tokens ?? { input: 0, output: 0 },
    durationMs: Date.now() - started,
  };
}

function readUsage(
  session: SessionLike,
  modelId: string | null,
): { cost: number; tokens: { input: number; output: number } } {
  try {
    const stats = session.getSessionStats?.();
    if (!stats) return { cost: 0, tokens: { input: 0, output: 0 } };
    const tokens = {
      input: stats.tokens?.input ?? 0,
      output: stats.tokens?.output ?? 0,
    };
    const sdkCost =
      typeof stats.cost === "number" && stats.cost > 0 ? stats.cost : null;
    const haveTokens = tokens.input + tokens.output > 0;
    const cost =
      sdkCost !== null
        ? sdkCost
        : haveTokens
          ? estimateCost(tokens, modelId || undefined)
          : 0;
    return { cost, tokens };
  } catch {
    return { cost: 0, tokens: { input: 0, output: 0 } };
  }
}

const defaultCreateSession: CreateSessionFn = async (ctx) => {
  const {
    agentDir,
    settingsManager,
    authStorage,
    modelRegistry,
    resourceLoader,
  } = await initSDKInfra(ctx.projectRoot, {
    noSkills: true,
    logPrefix: "[judge]",
  });

  let model: any = null;
  if (ctx.modelId) {
    const slash = ctx.modelId.indexOf("/");
    if (slash > 0) {
      const provider = ctx.modelId.slice(0, slash);
      const id = ctx.modelId.slice(slash + 1);
      model = modelRegistry.find(provider, id);
    }
  }
  if (!model) {
    const provider = settingsManager.getDefaultProvider();
    const id = settingsManager.getDefaultModel();
    if (provider && id) model = modelRegistry.find(provider, id);
  }

  const sessionManager = SessionManager.create(ctx.projectRoot);
  const { session }: any = await createAgentSession({
    cwd: ctx.projectRoot,
    agentDir,
    model,
    // tools: undefined (NOT []) so Pi SDK's initialActiveToolNames falls back
    // to the well-known built-ins (read/bash/edit/write) instead of leaving
    // the active set empty -- in which case pi-mcp-adapter's `mcp` proxy is
    // the only thing the LLM sees, and routes its plain text reply through
    // it. The outbound MCP call never resolves -> 90s judge timeout. Same
    // hazard the worker mitigates at runner.ts:506 (filter "mcp"); we mirror
    // that filter below as belt-and-suspenders. See memory:
    // pi-sdk-active-tool-set.md.
    tools: undefined,
    customTools: [],
    sessionManager,
    settingsManager,
    authStorage,
    modelRegistry,
    resourceLoader,
  });
  try {
    const current: string[] = session.getActiveToolNames?.() ?? [];
    const filtered = current.filter((n) => n !== "mcp");
    session.setActiveToolsByName?.(filtered);
  } catch {
    /* older SDK without these APIs: caller's prompt builder still steers
       the model to PASS:/FAIL: text; the worst case here is the original
       hang, which is no worse than before. */
  }
  return session as SessionLike;
};
