/**
 * OpenAI Fixed Provider Extension
 *
 * Thin wrapper around the native openai-completions provider that fixes
 * tool call handling for non-standard OpenAI-compatible servers (LM Studio,
 * vLLM, Ollama, local proxies, etc.) serving Qwen, GPT-OSS, and other models.
 *
 * Fixes applied:
 *   1. mapStopReason recovery: When the native provider throws on an
 *      unrecognized finish_reason (e.g. "", "eos_token"), the error event
 *      is intercepted. If tool calls exist in the output, stopReason is
 *      changed from "error" to "toolUse" so the agent loop executes them.
 *   2. finish_reason=stop override: When the native provider emits "done"
 *      with stopReason "stop" but tool calls are present, overrides to
 *      "toolUse". (Defense-in-depth alongside patch-deps.js Patch 1.)
 *   3. Qwen XML tool call extraction: When the server fails to parse Qwen's
 *      custom XML tool call format (because text precedes the XML), the raw
 *      XML ends up in text content with finish_reason=stop. This fix detects
 *      <function=NAME> patterns in text blocks, parses them into proper
 *      toolCall content blocks, and overrides stopReason to "toolUse".
 *      Format: <function=NAME><parameter=KEY>VALUE</parameter></function>
 *   4. Leaked <think> tag stripping: llama.cpp bug #20182 forces thinking=1
 *      for Qwen3.5 chat templates regardless of enable_thinking param. When
 *      the peg-native parser fails to fully separate thinking content,
 *      <think>...</think> blocks or orphaned </think> tags leak into text
 *      content and accumulate in conversation context. This fix strips them
 *      from the final AssistantMessage in both done and error handlers.
 *
 * Compat configuration (RC2/RC3/RC5) is handled via models.json compat
 * fields, not by this extension.
 *
 * Enable debug logging: set OPENAI_FIXED_DEBUG=1
 */

import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import type {
  Api,
  AssistantMessage,
  Context,
  Model,
  SimpleStreamOptions,
} from "@mariozechner/pi-ai";
import {
  streamSimple,
  createAssistantMessageEventStream,
  registerApiProvider,
} from "@mariozechner/pi-ai";
import { randomUUID } from "crypto";

// ---------------------------------------------------------------------------
// Fix 3: Qwen XML tool call parser
// Qwen3-Coder/Qwen3.5 emit tool calls as XML:
//   <tool_call>
//   <function=get_weather>
//   <parameter=location>Boston</parameter>
//   </function>
//   </tool_call>
// When the server doesn't convert this (mixed text+XML), we parse it here.
// ---------------------------------------------------------------------------

/** Regex to find Qwen-style function blocks in text content. */
const QWEN_FUNCTION_RE = /<function=([\w.-]+)>([\s\S]*?)<\/function>/g;

/** Regex to extract individual parameter key-value pairs. */
const QWEN_PARAM_RE = /<parameter=([\w.-]+)>([\s\S]*?)<\/parameter>/g;

/** Quick check for Qwen XML markers in text. */
function hasQwenXmlToolCalls(text: string): boolean {
  return text.includes("<function=");
}

interface ParsedQwenToolCall {
  name: string;
  arguments: Record<string, any>;
}

/**
 * Parse Qwen XML tool calls from text content.
 * Returns array of parsed tool calls (empty if none found).
 */
function parseQwenXmlToolCalls(text: string): ParsedQwenToolCall[] {
  const results: ParsedQwenToolCall[] = [];
  QWEN_FUNCTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = QWEN_FUNCTION_RE.exec(text)) !== null) {
    const funcName = match[1];
    const body = match[2];

    const args: Record<string, any> = {};
    QWEN_PARAM_RE.lastIndex = 0;
    let paramMatch: RegExpExecArray | null;
    while ((paramMatch = QWEN_PARAM_RE.exec(body)) !== null) {
      const key = paramMatch[1].trim();
      let value: any = paramMatch[2].trim();
      if (key) {
        // Try JSON parse for structured values, fall back to raw string
        try {
          value = JSON.parse(value);
        } catch {
          // keep as string
        }
        args[key] = value;
      }
    }

    results.push({ name: funcName, arguments: args });
  }

  return results;
}

/**
 * Strip Qwen XML tool call markers from text, leaving only the
 * preceding natural language portion (if any).
 */
function stripQwenXmlFromText(text: string): string {
  // Remove <tool_call>...</tool_call> wrappers and their content
  let cleaned = text.replace(/<tool_call>[\s\S]*?<\/tool_call>/g, "");
  // Remove any standalone <function=...>...</function> blocks not wrapped in <tool_call>
  cleaned = cleaned.replace(/<function=[\w.-]+>[\s\S]*?<\/function>/g, "");
  // Remove any trailing </tool_call> without a matching open tag
  cleaned = cleaned.replace(/<\/tool_call>/g, "");
  return cleaned.trim();
}

/**
 * Attempt to extract Qwen XML tool calls from an AssistantMessage's text blocks.
 * If found, mutates the message: replaces/trims text blocks, adds toolCall blocks,
 * and sets stopReason to "toolUse".
 * Returns true if tool calls were extracted.
 */
function extractQwenXmlToolCalls(msg: AssistantMessage): boolean {
  if (!msg?.content || msg.content.length === 0) return false;

  // Concatenate all text blocks to check for XML patterns
  const textBlocks = msg.content.filter((b: any) => b.type === "text");
  const fullText = textBlocks.map((b: any) => b.text || "").join("");

  if (!hasQwenXmlToolCalls(fullText)) return false;

  const parsed = parseQwenXmlToolCalls(fullText);
  if (parsed.length === 0) return false;

  // Strip XML from text blocks
  const cleanedText = stripQwenXmlFromText(fullText);

  // Rebuild content: keep non-text blocks, replace text with cleaned version, add tool calls
  const newContent: any[] = [];

  // Keep any non-text blocks (thinking, etc.)
  for (const block of msg.content) {
    if ((block as any).type !== "text") {
      newContent.push(block);
    }
  }

  // Add cleaned text if any remains
  if (cleanedText) {
    newContent.push({ type: "text", text: cleanedText });
  }

  // Add parsed tool calls
  for (const tc of parsed) {
    newContent.push({
      type: "toolCall",
      id: `call_${randomUUID().replace(/-/g, "").slice(0, 24)}`,
      name: tc.name,
      arguments: tc.arguments,
    });
  }

  msg.content = newContent;
  msg.stopReason = "toolUse";
  return true;
}

const DEBUG = process.env.OPENAI_FIXED_DEBUG === "1";

function dbg(...args: any[]) {
  if (DEBUG) {
    process.stderr.write(`[openai-fixed] ${args.join(" ")}\n`);
  }
}

// ---------------------------------------------------------------------------
// Fix 5: Boolean JSON-Schema sanitizer (request side)
// llama.cpp's json-schema-to-grammar rejects a boolean subschema (e.g.
// `items: true`, `properties.x: true`) with HTTP 400 "Unrecognized schema:
// true", failing the WHOLE request the moment any tool carries one. Real MCP
// tools hit this: e.g. Rust schemars emits `{"type":"array","items":true}` for
// a `Vec<serde_json::Value>` field (synapse's reflex_register / subscribe). In
// JSON Schema `true` and `{}` are identical ("accept any value"), so we rewrite
// boolean subschemas to `{}` before delegating to the native provider.
// additionalProperties / unevaluatedProperties booleans are left untouched --
// the converter already handles those and `false` there is load-bearing.
// ---------------------------------------------------------------------------

/** Keys whose value is a single subschema (`items` may also be an array). */
const SUBSCHEMA_KEYS = [
  "items", "additionalItems", "contains", "not",
  "propertyNames", "if", "then", "else",
];
/** Keys whose value is an object map of name -> subschema. */
const SUBSCHEMA_MAP_KEYS = [
  "properties", "patternProperties", "$defs", "definitions", "dependentSchemas",
];
/** Keys whose value is an array of subschemas. */
const SUBSCHEMA_LIST_KEYS = ["anyOf", "allOf", "oneOf", "prefixItems"];

/** A value in a subschema position: boolean -> {}, otherwise recurse. */
function asSubschema(v: any): any {
  return typeof v === "boolean" ? {} : sanitizeSchemaBooleans(v);
}

/**
 * Recursively rewrite boolean JSON-Schema subschemas to `{}` (mutates and
 * returns `node`; caller passes a deep clone so the original is untouched).
 */
function sanitizeSchemaBooleans(node: any): any {
  if (node === null || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map(sanitizeSchemaBooleans);
  for (const k of Object.keys(node)) {
    const v = node[k];
    if (SUBSCHEMA_KEYS.includes(k)) {
      node[k] = Array.isArray(v) ? v.map(asSubschema) : asSubschema(v);
    } else if (
      SUBSCHEMA_MAP_KEYS.includes(k) &&
      v && typeof v === "object" && !Array.isArray(v)
    ) {
      for (const pk of Object.keys(v)) v[pk] = asSubschema(v[pk]);
    } else if (SUBSCHEMA_LIST_KEYS.includes(k) && Array.isArray(v)) {
      node[k] = v.map(asSubschema);
    } else if (v && typeof v === "object") {
      node[k] = sanitizeSchemaBooleans(v);
    }
    // primitives (type, description, additionalProperties: bool, ...) kept as-is
  }
  return node;
}

/**
 * Return a context whose tool parameter schemas have boolean subschemas
 * rewritten to `{}`. Deep-clones only the affected tools so the caller's tool
 * registry is not mutated; returns the original context if nothing changed.
 */
function sanitizeContextTools(context: Context): Context {
  const ctx = context as any;
  // pi <= 0.85 passes tools as `context.tools`.
  if (Array.isArray(ctx?.tools)) {
    const newTools = sanitizeToolList(ctx.tools);
    return newTools ? ({ ...ctx, tools: newTools } as Context) : context;
  }
  // pi >= 0.86 passes a transcript: tools ride on system messages as `toolsAdded`.
  if (!Array.isArray(ctx?.messages)) return context;
  let changed = false;
  const messages = ctx.messages.map((m: any) => {
    if (m?.role !== "system" || !Array.isArray(m.toolsAdded)) return m;
    const newTools = sanitizeToolList(m.toolsAdded);
    if (!newTools) return m;
    changed = true;
    return { ...m, toolsAdded: newTools };
  });
  return changed ? ({ ...ctx, messages } as Context) : context;
}

/** Sanitized copy of `tools`, or null when no tool needed a change. */
function sanitizeToolList(tools: any[]): any[] | null {
  let changed = false;
  const newTools = tools.map((t: any) => {
    if (!t || typeof t.parameters !== "object" || t.parameters === null) return t;
    const before = JSON.stringify(t.parameters);
    const sanitized = sanitizeSchemaBooleans(JSON.parse(before));
    if (JSON.stringify(sanitized) !== before) {
      changed = true;
      dbg(`Fix 5: sanitized boolean subschema(s) in tool "${t.name}"`);
      return { ...t, parameters: sanitized };
    }
    return t;
  });
  return changed ? newTools : null;
}

/**
 * Wrapper around the native openai-completions streamSimple.
 *
 * Delegates to the built-in "openai-completions" API provider by
 * temporarily overriding model.api, then intercepts the event stream
 * to apply streaming fixes for non-standard servers.
 */
function streamOpenAIFixed(
  model: Model<any>,
  context: Context,
  options?: SimpleStreamOptions,
) {
  const proxy = createAssistantMessageEventStream();

  // Delegate to the native openai-completions provider.
  // The model's compat settings (from models.json) are preserved and
  // will be picked up by openai-completions' getCompat().
  const nativeModel = { ...model, api: "openai-completions" as Api };
  // Fix 5: strip boolean JSON-Schema subschemas from tool params so llama.cpp's
  // json-schema-to-grammar does not 400 with "Unrecognized schema: true".
  const safeContext = sanitizeContextTools(context);
  const native = streamSimple(nativeModel, safeContext, options);

  (async () => {
    try {
      for await (const event of native) {
        // --- Fix 1: mapStopReason recovery ---
        // When mapStopReason throws on an unrecognized finish_reason,
        // the native stream emits { type: "error", error: output }.
        // If the output contains tool calls, recover by emitting "done"
        // with stopReason "toolUse" so the agent loop executes them.
        if (event.type === "error") {
          const output = event.error as AssistantMessage;
          let hasToolCalls = output?.content?.some(
            (b: any) => b.type === "toolCall",
          );

          // Fix 3a: check for Qwen XML tool calls in text content (error path)
          if (!hasToolCalls && output?.content) {
            const extracted = extractQwenXmlToolCalls(output);
            if (extracted) {
              hasToolCalls = true;
              dbg("Fix 3a: Extracted Qwen XML tool calls from error event text content");
            }
          }

          // Fix 4a: Strip leaked <think> tags from text content (error path).
          // llama.cpp bug #20182: Qwen3.5 chat template forces thinking=1
          // regardless of enable_thinking param. When the peg-native parser
          // fails to fully separate thinking, <think> blocks or orphaned
          // </think> tags leak into text content and accumulate in context.
          if (output?.content) {
            for (const block of output.content) {
              if ((block as any).type === "text" && (block as any).text) {
                const original = (block as any).text;
                const stripped = original
                  .replace(/<think>[\s\S]*?<\/think>/g, "")
                  .replace(/^<\/think>\s*/g, "")
                  .trim();
                if (stripped !== original) {
                  (block as any).text = stripped;
                  dbg("Fix 4a: Stripped leaked think tags from error text content (" +
                    (original.length - stripped.length) + " chars removed)");
                }
              }
            }
            // Remove text blocks that became empty after stripping
            output.content = output.content.filter((b: any) =>
              b.type !== "text" || ((b as any).text && (b as any).text.length > 0)
            );
          }

          if (hasToolCalls) {
            dbg(
              "Recovered error->toolUse:",
              output.errorMessage,
              "toolCalls:",
              output.content.filter((b: any) => b.type === "toolCall").length,
            );
            output.stopReason = "toolUse";
            delete output.errorMessage;
            proxy.push({ type: "done", reason: "toolUse", message: output });
            continue;
          }
          dbg("Stream error (no tool calls):", output?.errorMessage);
        }

        // --- Fix 2: finish_reason=stop with tool calls ---
        // --- Fix 3: Qwen XML tool call extraction from text ---
        if (event.type === "done") {
          const msg = event.message as AssistantMessage;
          let hasToolCalls = msg?.content?.some(
            (b: any) => b.type === "toolCall",
          );

          // Fix 2: stop -> toolUse when structured tool calls already present
          if (event.reason === "stop" && hasToolCalls) {
            dbg("Fix 2: Override stopReason: stop -> toolUse");
            msg.stopReason = "toolUse";
            proxy.push({ type: "done", reason: "toolUse", message: msg });
            continue;
          }

          // Fix 3: If no structured tool calls but text contains Qwen XML,
          // parse the XML into toolCall blocks. This handles the case where
          // the server failed to convert Qwen's XML format (e.g. because
          // the model output text before the tool call XML).
          if (!hasToolCalls && msg?.content) {
            const extracted = extractQwenXmlToolCalls(msg);
            if (extracted) {
              const tcCount = msg.content.filter((b: any) => b.type === "toolCall").length;
              dbg(`Fix 3: Extracted ${tcCount} Qwen XML tool call(s) from text content`);
              proxy.push({ type: "done", reason: "toolUse", message: msg });
              continue;
            }
          }

          // Fix 4: Strip leaked <think> tags from text content.
          // llama.cpp bug #20182: Qwen3.5 chat template forces thinking=1
          // regardless of enable_thinking param. When the peg-native parser
          // fails to fully separate thinking, <think> blocks or orphaned
          // </think> tags leak into text content and accumulate in context.
          if (msg?.content) {
            for (const block of msg.content) {
              if ((block as any).type === "text" && (block as any).text) {
                const original = (block as any).text;
                const stripped = original
                  .replace(/<think>[\s\S]*?<\/think>/g, "")
                  .replace(/^<\/think>\s*/g, "")
                  .trim();
                if (stripped !== original) {
                  (block as any).text = stripped;
                  dbg("Fix 4: Stripped leaked think tags from text content (" +
                    (original.length - stripped.length) + " chars removed)");
                }
              }
            }
            // Remove text blocks that became empty after stripping
            msg.content = msg.content.filter((b: any) =>
              b.type !== "text" || ((b as any).text && (b as any).text.length > 0)
            );
          }

          // Diagnostic logging
          if (DEBUG) {
            const tc =
              msg?.content?.filter((b: any) => b.type === "toolCall").length ||
              0;
            const blocks = msg?.content?.length || 0;
            dbg(
              `stream done: stopReason=${event.reason} toolCalls=${tc} blocks=${blocks}`,
            );
          }
        }

        proxy.push(event);
      }
      proxy.end();
    } catch (err: any) {
      dbg("Unexpected wrapper error:", err?.message || err);
      proxy.push({
        type: "error",
        reason: "error",
        error: {
          stopReason: "error",
          content: [],
          errorMessage: err?.message || String(err),
        } as any,
      });
      proxy.end();
    }
  })();

  return proxy;
}

export default function openaiFixedExtension(pi: ExtensionAPI): void {
  process.stderr.write(
    "[openai-fixed] Extension loaded. Debug: " +
      (DEBUG ? "ON" : "OFF (set OPENAI_FIXED_DEBUG=1)") +
      "\n",
  );

  pi.registerProvider("openai-fixed", {
    api: "openai-fixed" as Api,
    streamSimple: streamOpenAIFixed,
  });

  // Register the API globally too. pi <= 0.79 did this inside registerProvider;
  // pi >= 0.80 scopes an extension's streamSimple to the provider it registers
  // under, so the models.json providers that declare `api: "openai-fixed"`
  // (hub, llama-swap, ...) failed with "No API provider registered". pi-ai
  // exports this under the legacy import name on both versions, and ExSecAI's
  // pinned 0.65 SDK loads this same file, so it must keep working there.
  registerApiProvider(
    {
      api: "openai-fixed" as Api,
      stream: streamOpenAIFixed,
      streamSimple: streamOpenAIFixed,
    },
    "extension:openai-fixed",
  );
}
