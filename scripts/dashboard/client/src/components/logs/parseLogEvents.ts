import type { ActivityCard, ActivityCardStatus, CardDetails } from '../../lib/types';

// ---- Types for JSONL session events ----
// Supports both Pi SDK format and Anthropic API streaming format.

interface ContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  // Anthropic API tool_use/tool_result
  name?: string;
  input?: unknown;
  content?: unknown;
  id?: string;
  tool_use_id?: string;
  // Pi SDK toolCall
  arguments?: unknown;
  thinkingSignature?: string;
}

/** Pi SDK message envelope (inside type:"message" events). */
interface PiMessage {
  role: string;
  content?: ContentBlock[];
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  usage?: { input: number; output: number; totalTokens: number; cost?: { total: number } };
  stopReason?: string;
  timestamp?: number;
  model?: string;
  api?: string;
  provider?: string;
}

export interface SessionEvent {
  _index?: number;
  type: string;
  // Pi SDK format: events wrapped in { type:"message", message:{...} }
  message?: PiMessage;
  id?: string;
  parentId?: string | null;
  timestamp?: string;
  modelId?: string;
  provider?: string;
  thinkingLevel?: string;
  version?: number;
  // Anthropic API format: flat events
  role?: string;
  content?: ContentBlock[];
  content_block?: ContentBlock;
  delta?: ContentBlock & { text?: string };
  stop_reason?: string;
  model?: string;
  usage?: { input_tokens: number; output_tokens: number };
  [key: string]: unknown;
}

// ---- Shared regex patterns for log line parsing ----

const RE_EXEC_TOOL = /^\[([^\]]+)\]\s*(?:\[([^\]]*)\]\s*)?Executing tool:\s*(.+)$/;
const RE_TOOL_FINISHED = /^\[([^\]]+)\]\s*(?:\[([^\]]*)\]\s*)?Tool\s+(\S+)\s+finished\.$/;
const RE_STEP_COMPLETED = /^\[([^\]]+)\]\s*(?:\[([^\]]*)\]\s*)?Step completed\.$/;
const RE_OUTPUT_DIR = /^\[([^\]]+)\]\s*(?:\[([^\]]*)\]\s*)?Output directory:\s*(.+)$/;

// ---- Helpers: detect and extract tool data from both formats ----

function createIdGenerator(): () => string {
  let counter = 0;
  return () => `ac-${++counter}-${Date.now()}`;
}

/**
 * Check if event is a tool result (Pi SDK: role=toolResult, Anthropic: tool_result).
 */
function hasToolResult(event: SessionEvent): boolean {
  // Pi SDK: { type:"message", message:{ role:"toolResult" } }
  if (event.message?.role === 'toolResult') return true;
  // Anthropic API flat: { content:[{ type:"tool_result" }] }
  if (event.content) {
    if (event.content.some(b => b.type === 'tool_result')) return true;
  }
  return false;
}

interface ToolUseInfo {
  name: string;
  id: string;
  inputStr: string;
}

/**
 * Extract all tool call blocks from an event.
 * Pi SDK: content blocks with type:"toolCall" (name, arguments, id)
 * Anthropic: content blocks with type:"tool_use" (name, input, id)
 */
function getToolCalls(event: SessionEvent): ToolUseInfo[] {
  const results: ToolUseInfo[] = [];
  const contentArr = event.message?.content || event.content;
  if (!contentArr) return results;

  for (const block of contentArr) {
    if (block.type === 'toolCall') {
      // Pi SDK format
      results.push({
        name: block.name || 'unknown',
        id: block.id || `tool-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        inputStr: block.arguments ? stringify(block.arguments) : '',
      });
    } else if (block.type === 'tool_use') {
      // Anthropic API format
      results.push({
        name: block.name || 'unknown',
        id: block.id || `tool-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        inputStr: block.input ? stringify(block.input) : '',
      });
    }
  }
  // Anthropic streaming: content_block
  if (results.length === 0 && event.content_block?.type === 'tool_use') {
    const cb = event.content_block;
    results.push({
      name: cb.name || 'unknown',
      id: cb.id || `tool-${Date.now()}`,
      inputStr: cb.input ? stringify(cb.input) : '',
    });
  }
  return results;
}

interface ToolResultInfo {
  toolCallId: string;
  toolName: string;
  resultStr: string;
  isError: boolean;
}

/**
 * Extract tool result data from an event.
 * Pi SDK: { message:{ role:"toolResult", toolCallId, toolName, content } }
 * Anthropic: { content:[{ type:"tool_result", tool_use_id, content }] }
 */
function getToolResult(event: SessionEvent): ToolResultInfo | null {
  // Pi SDK format
  const msg = event.message;
  if (msg?.role === 'toolResult') {
    const contentStr = msg.content
      ? msg.content.map(b => b.text || '').join('\n')
      : '';
    return {
      toolCallId: msg.toolCallId || '',
      toolName: msg.toolName || '',
      resultStr: contentStr,
      isError: msg.isError || false,
    };
  }
  // Anthropic flat format
  if (event.content) {
    const block = event.content.find(b => b.type === 'tool_result');
    if (block) {
      return {
        toolCallId: block.tool_use_id || '',
        toolName: '',
        resultStr: block.content ? stringify(block.content) : '',
        isError: false,
      };
    }
  }
  return null;
}

/**
 * Extract text and thinking blocks from an assistant message.
 */
function getAssistantText(event: SessionEvent): { text: string; thinking: string } {
  const contentArr = event.message?.content || event.content;
  const role = event.message?.role || event.role;
  if (role !== 'assistant' || !contentArr) return { text: '', thinking: '' };

  const textParts: string[] = [];
  const thinkParts: string[] = [];
  for (const block of contentArr) {
    if (block.type === 'text' && block.text) {
      textParts.push(block.text);
    } else if (block.type === 'thinking' && block.thinking) {
      thinkParts.push(block.thinking);
    }
  }
  return { text: textParts.join('\n'), thinking: thinkParts.join('\n') };
}

/**
 * Get usage stats from an event.
 * Pi SDK: event.message.usage { input, output, totalTokens }
 * Anthropic: event.usage { input_tokens, output_tokens }
 */
function getUsage(event: SessionEvent): { total: number; cost?: number } | null {
  const piUsage = event.message?.usage;
  if (piUsage) {
    return {
      total: piUsage.totalTokens || (piUsage.input + piUsage.output),
      cost: piUsage.cost?.total,
    };
  }
  const apiUsage = event.usage;
  if (apiUsage) {
    return { total: apiUsage.input_tokens + apiUsage.output_tokens };
  }
  return null;
}

// ---- Shared card mappers (used by both batch and streaming parsers) ----

/**
 * Maps a system/config event to an ActivityCard, or returns null if not handled.
 */
function mapSystemEvent(
  event: SessionEvent,
  nextId: () => string,
): ActivityCard | null {
  if (event.type === 'session') {
    const model = event.modelId || (event.model as string) || '';
    return {
      id: nextId(), type: 'system', title: 'Session Started',
      summary: model ? `Model: ${model}` : `Session v${event.version || '?'}`,
      timestamp: (event.timestamp as string) || '', status: 'complete',
    };
  }
  if (event.type === 'model_change') {
    return {
      id: nextId(), type: 'system', title: 'Model Changed',
      summary: `${event.modelId || event.model || 'unknown'}`,
      timestamp: (event.timestamp as string) || '', status: 'complete',
    };
  }
  if (event.type === 'thinking_level_change') {
    return {
      id: nextId(), type: 'system', title: 'Config Change',
      summary: `Thinking: ${event.thinkingLevel || 'unknown'}`,
      timestamp: (event.timestamp as string) || '', status: 'complete',
    };
  }
  if (event.type === 'message_stop' && event.usage) {
    const usage = event.usage;
    const totalTokens = usage.input_tokens + usage.output_tokens;
    return {
      id: nextId(), type: 'system', title: 'Turn Complete',
      summary: `${totalTokens.toLocaleString()} tokens used`,
      timestamp: '', status: 'complete',
    };
  }
  return null;
}

/**
 * Creates thinking + text response cards from an assistant message.
 * Does NOT handle tool calls -- those differ between batch/streaming.
 */
function mapAssistantCards(
  event: SessionEvent,
  nextId: () => string,
  toolCalls: ToolUseInfo[],
): ActivityCard[] {
  const { text, thinking } = getAssistantText(event);
  const result: ActivityCard[] = [];

  if (thinking.trim().length > 20) {
    result.push({
      id: nextId(), type: 'thinking', title: 'Agent Thinking',
      summary: truncate(thinking, 120), details: thinking,
      structuredDetails: { reasoning: thinking },
      timestamp: (event.timestamp as string) || '', status: 'complete',
    });
  }
  if (text.trim().length > 10 && toolCalls.length === 0) {
    result.push({
      id: nextId(), type: 'thinking', title: 'Agent Response',
      summary: truncate(text, 120), details: text,
      structuredDetails: { reasoning: text },
      timestamp: (event.timestamp as string) || '', status: 'complete',
    });
  }
  return result;
}

/**
 * Creates a usage/turn-complete card if applicable.
 */
function mapUsageCard(
  event: SessionEvent,
  nextId: () => string,
  toolCalls: ToolUseInfo[],
): ActivityCard | null {
  const usage = getUsage(event);
  if (usage && event.message?.stopReason && toolCalls.length === 0) {
    // pi prices a model its registry lists at cost 0 (every proxied model) at
    // exactly $0, so a zero here means UNPRICED, not free. The run's real cost
    // is on Results (the supervisor estimates it from tokens when pi says 0);
    // printing "$0.0000" here contradicted it (TASKS-36).
    const costStr = usage.cost ? ` ($${usage.cost.toFixed(4)})` : '';
    return {
      id: nextId(), type: 'system', title: 'Turn Complete',
      summary: `${usage.total.toLocaleString()} tokens${costStr}`,
      timestamp: (event.timestamp as string) || '', status: 'complete',
    };
  }
  return null;
}

// ---- Shared tool card helpers (used by both batch and streaming parsers) ----

/**
 * Build a tool ActivityCard from a ToolUseInfo.
 * Batch parser passes status='complete' (with result from look-ahead);
 * streaming parser passes status='running' (result arrives later).
 */
function createToolCard(
  nextId: () => string,
  tc: ToolUseInfo,
  timestamp: string,
  status: ActivityCardStatus,
  resultStr?: string,
  resultIsError?: boolean,
): ActivityCard {
  const inputSummary = summarizeInput(tc.name, tc.inputStr);
  const structuredDetails: CardDetails = {
    input: tc.inputStr ? truncate(tc.inputStr, 800) : undefined,
    result: resultStr ? truncate(resultStr, 2000) : undefined,
  };
  let details: string | undefined;
  if (resultStr) {
    details = `Input:\n${truncate(tc.inputStr, 500)}\n\nResult:\n${truncate(resultStr, 1000)}`;
  } else if (tc.inputStr) {
    details = `Input:\n${truncate(tc.inputStr, 800)}`;
  }
  return {
    id: nextId(), type: 'tool',
    title: formatToolTitle(tc.name),
    summary: inputSummary,
    details, structuredDetails,
    timestamp,
    status: resultIsError ? 'error' : status,
    toolName: tc.name,
  };
}

/**
 * Merge a tool result into an existing tool card, returning the updated card.
 */
function applyToolResult(baseCard: ActivityCard, result: ToolResultInfo): ActivityCard {
  const existingInput = baseCard.structuredDetails?.input || '';
  return {
    ...baseCard,
    status: result.isError ? 'error' : 'complete',
    details: existingInput
      ? `Input:\n${existingInput}\n\nResult:\n${truncate(result.resultStr, 1000)}`
      : result.resultStr ? `Result:\n${truncate(result.resultStr, 1000)}` : baseCard.details,
    structuredDetails: {
      ...baseCard.structuredDetails,
      result: result.resultStr ? truncate(result.resultStr, 2000) : undefined,
    },
  };
}

// ---- Parse JSONL session events into ActivityCards ----

/**
 * Groups JSONL session events into meaningful ActivityCards.
 * Supports both Pi SDK and Anthropic API event formats.
 */
export function parseSessionEvents(events: SessionEvent[]): ActivityCard[] {
  const cards: ActivityCard[] = [];
  const nextId = createIdGenerator();
  // Map from toolCallId -> index in cards array for result merging
  const pendingToolCardIds = new Map<string, string>();

  for (let i = 0; i < events.length; i++) {
    const event = events[i];

    // Skip streaming lifecycle events (batch parser only needs complete messages)
    if (event.type === 'message_start' || event.type === 'message_update' ||
        event.type === 'turn_start' || event.type === 'turn_end' ||
        event.type === 'agent_start' || event.type === 'agent_end' ||
        event.type === 'tool_execution_start' || event.type === 'tool_execution_end' ||
        event.type === 'tool_execution_update') {
      continue;
    }

    // System events: session start, model change, thinking level, message_stop
    const sysCard = mapSystemEvent(event, nextId);
    if (sysCard) { cards.push(sysCard); continue; }

    // Tool results: merge into existing tool card or create standalone
    if (hasToolResult(event)) {
      const result = getToolResult(event);
      if (!result) continue;

      const cardId = pendingToolCardIds.get(result.toolCallId);
      if (cardId) {
        const cardIdx = cards.findIndex(c => c.id === cardId);
        if (cardIdx !== -1) {
          cards[cardIdx] = applyToolResult(cards[cardIdx], result);
        }
        pendingToolCardIds.delete(result.toolCallId);
      }
      // Don't create standalone cards for orphan results
      continue;
    }

    // Assistant messages: may contain text, thinking, and tool calls
    const role = event.message?.role || event.role;
    if (role === 'assistant') {
      const toolCalls = getToolCalls(event);

      // Create thinking + text cards
      const assistCards = mapAssistantCards(event, nextId, toolCalls);
      assistCards.forEach(c => cards.push(c));

      // Create tool cards (with look-ahead for matching result)
      for (const tc of toolCalls) {
        let resultStr = '';
        let resultIsError = false;
        for (let j = i + 1; j < events.length && j <= i + 20; j++) {
          if (hasToolResult(events[j])) {
            const res = getToolResult(events[j]);
            if (res && res.toolCallId === tc.id) {
              resultStr = res.resultStr;
              resultIsError = res.isError;
              break;
            }
          }
        }

        const card = createToolCard(
          nextId, tc, (event.timestamp as string) || '',
          'complete', resultStr || undefined, resultIsError,
        );
        cards.push(card);

        if (!resultStr) {
          pendingToolCardIds.set(tc.id, card.id);
        }
      }

      // Add usage stats as a system card (only for end-of-turn messages)
      const usageCard = mapUsageCard(event, nextId, toolCalls);
      if (usageCard) cards.push(usageCard);

      continue;
    }

    // Skip user messages (bootstrap prompt) and other noise
  }

  return cards;
}

// ---- Parse task.log lines into ActivityCards ----

interface PartialCard {
  toolName?: string;
  input?: string;
  timestamp?: string;
  lines: string[];
}

/**
 * Parse an array of task.log lines into ActivityCards.
 */
export function mergeLogLines(lines: string[]): ActivityCard[] {
  const cards: ActivityCard[] = [];
  const nextId = createIdGenerator();
  let current: PartialCard | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Match: [timestamp] [taskname] Executing tool: {toolName}
    const execMatch = trimmed.match(RE_EXEC_TOOL);
    if (execMatch) {
      // Flush previous card
      if (current) {
        cards.push(buildCardFromPartial(nextId, current));
      }
      current = {
        toolName: execMatch[3].trim(),
        timestamp: execMatch[1],
        input: '',
        lines: [trimmed],
      };
      continue;
    }

    // Match: [timestamp] Input: { ... (start of input JSON)
    const inputMatch = trimmed.match(/^\[([^\]]+)\]\s*Input:\s*(.*)$/);
    if (inputMatch && current) {
      current.input = inputMatch[2];
      current.lines.push(trimmed);
      continue;
    }

    // Match: [timestamp] [taskname] Tool {name} finished.
    const finishMatch = trimmed.match(RE_TOOL_FINISHED);
    if (finishMatch && current) {
      current.lines.push(trimmed);
      cards.push(buildCardFromPartial(nextId, current));
      current = null;
      continue;
    }

    // Match: [timestamp] [taskname] Step completed.
    const stepMatch = trimmed.match(RE_STEP_COMPLETED);
    if (stepMatch) {
      // Flush any pending card
      if (current) {
        cards.push(buildCardFromPartial(nextId, current));
        current = null;
      }
      continue;
    }

    // Match: [timestamp] [taskname] Output directory: ...
    const outputDirMatch = trimmed.match(RE_OUTPUT_DIR);
    if (outputDirMatch) {
      cards.push({
        id: nextId(),
        type: 'system',
        title: 'Task Started',
        summary: `Output: ${outputDirMatch[3].split(/[\\/]/).slice(-2).join('/')}`,
        timestamp: outputDirMatch[1],
        status: 'complete',
      });
      continue;
    }

    // Continuation line (part of JSON input or other data)
    if (current) {
      if (current.input !== undefined) {
        current.input += '\n' + trimmed;
      }
      current.lines.push(trimmed);
      continue;
    }
  }

  // Flush final pending card
  if (current) {
    cards.push(buildCardFromPartial(nextId, current, true));
  }

  return cards;
}

/**
 * Parse a single incoming SSE line into a partial update.
 * Returns an ActivityCard if the line starts or finishes a tool, or null.
 */
export function parseLogLine(line: string): { action: 'start' | 'finish' | 'step' | 'info'; card?: Partial<ActivityCard> } | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  // Executing tool
  const execMatch = trimmed.match(RE_EXEC_TOOL);
  if (execMatch) {
    const tool = execMatch[3].trim();
    return {
      action: 'start',
      card: {
        type: 'tool',
        title: formatToolTitle(tool),
        toolName: tool,
        timestamp: execMatch[1],
        status: 'running' as ActivityCardStatus,
      },
    };
  }

  // Tool finished
  const finishMatch = trimmed.match(RE_TOOL_FINISHED);
  if (finishMatch) {
    return { action: 'finish', card: { toolName: finishMatch[3], status: 'complete' as ActivityCardStatus } };
  }

  // Step completed
  if (RE_STEP_COMPLETED.test(trimmed)) {
    return { action: 'step' };
  }

  // Output directory (task start)
  const outputMatch = trimmed.match(RE_OUTPUT_DIR);
  if (outputMatch) {
    return {
      action: 'info',
      card: {
        type: 'system',
        title: 'Task Started',
        summary: `Output: ${outputMatch[3].split(/[\\/]/).slice(-2).join('/')}`,
        timestamp: outputMatch[1],
        status: 'complete' as ActivityCardStatus,
      },
    };
  }

  return null;
}

// ---- Formatting helpers ----

function formatToolTitle(toolName: string): string {
  const names: Record<string, string> = {
    bash: 'Terminal Command',
    read: 'Read File',
    write: 'Write File',
    edit: 'Edit File',
    memory_search: 'Memory Search',
    memory_write: 'Memory Write',
    create_task: 'Create Task',
    web_search: 'Web Search',
    list_dir: 'List Directory',
    find_file: 'Find File',
  };
  return names[toolName] || `Tool: ${toolName}`;
}

function summarizeInput(toolName: string, input: string): string {
  try {
    const obj = JSON.parse(input);
    if (toolName === 'bash' && obj.command) {
      return truncate(String(obj.command), 100);
    }
    if ((toolName === 'read' || toolName === 'write' || toolName === 'edit') && obj.path) {
      return String(obj.path).split(/[\\/]/).slice(-2).join('/');
    }
    if (toolName === 'memory_search' && obj.query) {
      return truncate(String(obj.query), 80);
    }
    if (toolName === 'create_task' && obj.name) {
      return `Task: ${obj.name}`;
    }
  } catch {
    // Not valid JSON, just truncate
  }
  return truncate(input, 100);
}

function stringify(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function truncate(str: string, max: number): string {
  if (str.length <= max) return str;
  return str.slice(0, max) + '...';
}

function buildCardFromPartial(nextId: () => string, partial: PartialCard, isRunning = false): ActivityCard {
  const toolName = partial.toolName || 'unknown';
  const inputSummary = partial.input ? summarizeInput(toolName, partial.input) : '';

  return {
    id: nextId(),
    type: 'tool',
    title: formatToolTitle(toolName),
    summary: inputSummary || toolName,
    details: partial.input ? `Input:\n${truncate(partial.input, 800)}` : undefined,
    timestamp: partial.timestamp || '',
    status: isRunning ? 'running' : 'complete',
    toolName,
  };
}

// ---- Incremental stream parser for real-time JSONL events ----

interface PendingTool {
  cardId: string;
  card: ActivityCard;
}

interface StreamParserState {
  cards: ActivityCard[];
  pendingTools: Map<string, PendingTool>;
  processedCount: number;
  currentStreamingCardId: string | null;
}

/**
 * Creates a stateful parser that incrementally converts JSONL session
 * events into ActivityCards. Handles toolCall -> toolResult pairing
 * across separate events arriving over time.
 * Supports both Pi SDK and Anthropic API event formats.
 */
export function createStreamParser() {
  const nextId = createIdGenerator();
  const state: StreamParserState = {
    cards: [],
    pendingTools: new Map(),
    processedCount: 0,
    currentStreamingCardId: null,
  };

  return {
    state,

    /**
     * Process new events starting from the given offset.
     * Returns the updated cards array.
     */
    processEvents(events: SessionEvent[]): ActivityCard[] {
      if (events.length <= state.processedCount) return state.cards;

      const newEvents = events.slice(state.processedCount);
      state.processedCount = events.length;

      for (const event of newEvents) {
        // Skip non-message lifecycle events
        if (event.type === 'turn_start' || event.type === 'turn_end' ||
            event.type === 'agent_start' || event.type === 'agent_end' ||
            event.type === 'tool_execution_start' || event.type === 'tool_execution_end' ||
            event.type === 'tool_execution_update') {
          continue;
        }

        // message_start: create streaming indicator for assistant turns
        if (event.type === 'message_start') {
          if (event.message?.role === 'assistant') {
            const cardId = nextId();
            state.cards.push({
              id: cardId, type: 'thinking', title: 'Agent Thinking',
              summary: '...', timestamp: (event.timestamp as string) || '',
              status: 'running',
            });
            state.currentStreamingCardId = cardId;
          }
          continue;
        }

        // message_update: update streaming indicator with latest content
        if (event.type === 'message_update') {
          if (state.currentStreamingCardId) {
            const cardIdx = state.cards.findIndex(c => c.id === state.currentStreamingCardId);
            if (cardIdx !== -1) {
              const { text, thinking } = getAssistantText(event);
              const displayText = thinking || text;
              if (displayText.trim().length > 0) {
                state.cards[cardIdx] = {
                  ...state.cards[cardIdx],
                  summary: truncate(displayText, 120),
                };
              }
            }
          }
          continue;
        }

        // message_end: remove streaming indicator, then fall through to normal processing
        if (event.type === 'message_end') {
          if (state.currentStreamingCardId) {
            const cardIdx = state.cards.findIndex(c => c.id === state.currentStreamingCardId);
            if (cardIdx !== -1) {
              state.cards.splice(cardIdx, 1);
            }
            state.currentStreamingCardId = null;
          }
          // Fall through to existing role-based processing below
        }

        // System events: session start, model change, thinking level, message_stop
        const sysCard = mapSystemEvent(event, nextId);
        if (sysCard) { state.cards.push(sysCard); continue; }

        // Tool result: merge with pending tool card
        if (hasToolResult(event)) {
          const result = getToolResult(event);
          if (!result) continue;

          const pending = state.pendingTools.get(result.toolCallId);
          if (pending) {
            const cardIdx = state.cards.findIndex(c => c.id === pending.cardId);
            if (cardIdx !== -1) {
              state.cards[cardIdx] = applyToolResult(pending.card, result);
            }
            state.pendingTools.delete(result.toolCallId);
          } else {
            // Orphan result -- find last running card and complete it
            for (let i = state.cards.length - 1; i >= 0; i--) {
              if (state.cards[i].status === 'running') {
                state.cards[i] = applyToolResult(state.cards[i], result);
                break;
              }
            }
          }
          continue;
        }

        // Assistant messages: may contain text, thinking, and tool calls
        const role = event.message?.role || event.role;
        if (role === 'assistant') {
          const toolCalls = getToolCalls(event);

          // Create thinking + text cards
          const assistCards = mapAssistantCards(event, nextId, toolCalls);
          assistCards.forEach(c => state.cards.push(c));

          // Create tool cards (running status -- result arrives later)
          for (const tc of toolCalls) {
            const card = createToolCard(
              nextId, tc, (event.timestamp as string) || '', 'running',
            );
            state.cards.push(card);
            state.pendingTools.set(tc.id, { cardId: card.id, card });
          }

          // Usage stats for end-of-turn (only if no tool calls)
          const usageCard = mapUsageCard(event, nextId, toolCalls);
          if (usageCard) state.cards.push(usageCard);

          continue;
        }

        // Skip user messages and other noise
      }

      return state.cards;
    },

    /** Reset parser state (e.g. when switching to full session events). */
    reset() {
      state.cards = [];
      state.pendingTools.clear();
      state.processedCount = 0;
      state.currentStreamingCardId = null;
    },
  };
}
