import { bootstrapAgentSession } from './agent-bootstrap.js';

const VALID_TYPES = ['persona', 'task', 'prd', 'brief', 'recurring-task', 'agent-role', 'suggest-archetypes', 'council-design'];

/** The workflows council-engine.js actually implements. A design naming any other value is rejected. */
const COUNCIL_WORKFLOWS = ['full', 'quick', 'debate-to-consensus', 'fanout'];

/**
 * AI Expand Service -- generates structured content from short prompts.
 * Each expand type has a specialized prompt template and expected response shape.
 */
export class AiExpandService {
  constructor(projectRoot) {
    this.projectRoot = projectRoot;
  }

  /**
   * @param {string} type - One of VALID_TYPES
   * @param {string} prompt - User's short description
   * @param {object} context - Optional context (varies by type)
   * @returns {Promise<{ result: object, model: string }>}
   */
  async expand(type, prompt, context = {}) {
    if (!VALID_TYPES.includes(type)) {
      throw new Error(`Unknown expand type: ${type}`);
    }
    if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
      throw new Error('Prompt is required');
    }

    const fullPrompt = this._buildPrompt(type, prompt.trim(), context);

    const { session } = await bootstrapAgentSession(this.projectRoot, {
      sessionMode: 'create',
      logPrefix: '[AiWizard]',
    });

    let responseText = '';
    const unsubscribe = session.subscribe((event) => {
      if (event.type === 'message_update' && event.assistantMessageEvent) {
        const ame = event.assistantMessageEvent;
        if (ame.type === 'text_delta') {
          responseText += (ame.textDelta || ame.delta || '');
        }
      }
    });

    const modelName = session.model?.name || session.model?.modelId || 'unknown';

    try {
      await session.prompt(fullPrompt);
    } finally {
      unsubscribe();
    }

    const result = this._parseResponse(type, responseText);
    return { result, model: modelName };
  }

  _buildPrompt(type, prompt, context) {
    const builders = {
      persona: this._buildPersonaPrompt,
      task: this._buildTaskPrompt,
      prd: this._buildPrdPrompt,
      brief: this._buildBriefPrompt,
      'recurring-task': this._buildRecurringTaskPrompt,
      'agent-role': this._buildAgentRolePrompt,
      'suggest-archetypes': this._buildSuggestArchetypesPrompt,
      'council-design': this._buildCouncilDesignPrompt,
    };
    return builders[type].call(this, prompt, context);
  }

  _buildPersonaPrompt(prompt, _context) {
    return `You are a council agent persona designer. Given a short description, generate a structured persona for an AI council agent.

User description: "${prompt}"

Respond with ONLY a JSON object (no markdown fences, no explanation) with these fields:
- "label": short display name for the agent (2-4 words)
- "temperature": recommended temperature 0.0-1.0 (lower = more analytical, higher = more creative)
- "persona": detailed persona text (2-4 paragraphs) describing the agent's background, expertise, communication style, and perspective they bring to discussions

Example:
{"label":"Clinical Psychologist","temperature":0.4,"persona":"A licensed clinical psychologist with 15 years of experience in cognitive behavioral therapy..."}

Generate the JSON now:`;
  }

  _buildTaskPrompt(prompt, _context) {
    return `You are a task definition expert for an AI executive secretary system. Given a short description, generate a complete task markdown file with frontmatter fields and body.

User description: "${prompt}"

Available agents: admin-assistant, research-analyst, content-publisher, email-specialist, financial-analyst, fact-checker, briefing-compiler, SELF

Respond with ONLY a JSON object (no markdown fences, no explanation) with these fields:
- "name": short filename-friendly task name (lowercase, hyphens)
- "agent": best agent role for this task
- "skills": array of relevant skill names (can be empty)
- "priority": "1" to "5" (1=critical, 3=normal, 5=low)
- "schedule": schedule expression if recurring (e.g. "daily 9:00 AM") or null
- "description": one-line description
- "deliverables": array of expected output items
- "content": full task markdown starting with frontmatter fields (Status: pending, Priority, Agent, Schedule if applicable) followed by body with Objective, Context, Deliverables, and Constraints sections

Example content format:
"Status: pending\\nPriority: 3\\nAgent: research-analyst\\n\\n## Objective\\n...\\n\\n## Deliverables\\n- ...\\n\\n## Constraints\\n- ..."

Generate the JSON now:`;
  }

  _buildPrdPrompt(prompt, _context) {
    return `You are a product requirements expert. Given a feature description, generate a complete PRD (Product Requirements Document) for an autonomous coding agent.

Feature description: "${prompt}"

Respond with ONLY a JSON object (no markdown fences, no explanation) with these fields:
- "overview": 1-2 sentence summary
- "successCriteria": bullet list as string of what defines success
- "verification": how to verify the implementation works
- "userStories": array of objects with "id" (US-001 format), "title", and "criteria" (array of acceptance criteria strings)
- "content": full PRD markdown with these sections: ## Overview, ## User Stories (with acceptance criteria), ## Technical Notes, ## Success Criteria, ## Verification

The content should be detailed enough for an autonomous coding agent to implement without further clarification.

Generate the JSON now:`;
  }

  _buildBriefPrompt(prompt, context) {
    const topicLine = context.topic ? `Topic: "${context.topic}"` : '';
    const templateLine = context.template ? `Template: ${context.template}` : '';
    const agentCountLine = context.agentCount ? `Number of agents: ${context.agentCount}` : '';
    const extras = [topicLine, templateLine, agentCountLine].filter(Boolean).join('\n');

    return `You are a council discussion facilitator. Generate a structured brief for an AI council discussion.

User description: "${prompt}"
${extras ? extras + '\n' : ''}
Respond with ONLY a JSON object (no markdown fences, no explanation) with this field:
- "brief": structured markdown brief with these sections:
  ## Goals
  (2-4 specific goals for the discussion)
  ## Key Questions
  (3-5 questions the council should address)
  ## Context
  (relevant background information)
  ## Success Criteria
  (how to evaluate if the discussion was productive)
  ## Constraints
  (any boundaries or limitations to respect)

Generate the JSON now:`;
  }

  _buildRecurringTaskPrompt(prompt, context) {
    const taskNameLine = context.taskName ? `Task name: "${context.taskName}"` : '';
    const scheduleLine = context.schedule ? `Current schedule: "${context.schedule}"` : '';
    const extras = [taskNameLine, scheduleLine].filter(Boolean).join('\n');

    return `You are a task automation expert. Given a description of a recurring task, generate its full definition.

User description: "${prompt}"
${extras ? extras + '\n' : ''}
Available agents: admin-assistant, research-analyst, content-publisher, email-specialist, financial-analyst, fact-checker, briefing-compiler, SELF
Available schedules: "every 1 hour", "every 5 hours", "every 12 hours", "daily 9:00 AM", "weekly Monday 9:00 AM"

Respond with ONLY a JSON object (no markdown fences, no explanation) with these fields:
- "taskName": short descriptive name (lowercase, hyphens)
- "schedule": appropriate schedule expression
- "agent": best agent for this recurring task
- "description": detailed task description (2-3 paragraphs) explaining what the agent should do each time
- "deliverables": array of expected outputs per run
- "content": full task markdown body (after frontmatter) with Objective, Process, Deliverables sections

Generate the JSON now:`;
  }

  _buildAgentRolePrompt(prompt, _context) {
    return `You are an AI agent role designer. Given a short description, generate a complete agent role definition markdown file.

User description: "${prompt}"

Respond with ONLY a JSON object (no markdown fences, no explanation) with this field:
- "content": full agent role markdown with these sections:
  # [Agent Name]
  ## Role
  (1-2 paragraphs defining the agent's primary role and expertise)
  ## Framework
  (step-by-step approach the agent follows for tasks)
  ## Tone & Style
  (communication style, formality level, vocabulary preferences)
  ## Constraints
  (boundaries, limitations, things to avoid)
  ## Specializations
  (specific domains or task types this agent excels at)

The content should define a clear, focused AI agent persona that can be used to guide task execution.

Generate the JSON now:`;
  }

  _buildSuggestArchetypesPrompt(prompt, context) {
    const builtInList = [
      'analyst (data-driven, temp 0.3)',
      'creative (lateral thinker, temp 0.9)',
      'devils-advocate (challenges consensus, temp 0.6)',
      'optimist (opportunities focus, temp 0.7)',
      'expert (domain knowledge, temp 0.4)',
      'mediator (finds common ground, temp 0.5)',
      'visionary (big picture, temp 0.8)',
      'pragmatist (practical, temp 0.4)',
    ].join(', ');

    return `You are a council composition expert. Given a discussion topic, suggest the ideal mix of agent archetypes for a productive roundtable discussion.

Topic: "${prompt}"

Built-in archetypes available: ${builtInList}

Respond with ONLY a JSON object (no markdown fences, no explanation) with these fields:
- "reasoning": 1-2 sentences explaining why this mix works for the topic
- "archetypes": array of 3-5 archetype objects, each with:
  - "name": archetype name (use built-in names when they fit, or invent new ones)
  - "temperature": 0.0-1.0
  - "persona": 1-2 sentence persona description
  - "color": hex color string (e.g. "#3b82f6")

Prefer using built-in archetypes when they fit the topic, but feel free to suggest custom ones when the topic demands specialized perspectives.

Generate the JSON now:`;
  }

  /**
   * A whole council from one question: which workflow to run, how many rounds,
   * the background brief, and the panel. Unlike 'suggest-archetypes' (panel
   * only) this proposes the run shape too, so the form can apply it in one go.
   */
  _buildCouncilDesignPrompt(prompt, context) {
    const briefLine = context.brief ? `Existing brief to improve on:\n${context.brief}` : '';

    return `You are a council designer. Given the question a user wants argued, design the whole council: how the room should run, and who should be in it.

Council question: "${prompt}"
${briefLine ? briefLine + '\n' : ''}
Workflows available -- pick exactly one:
- "full": round-robin every seat for several rounds; stops early if the room converges. Best for open questions that benefit from rebuttal.
- "quick": exactly one round, then a verdict. Best when you want fast, cheap coverage.
- "debate-to-consensus": round-robin until the room agrees or the round cap is hit. Best for a decision that needs a settled answer.
- "fanout": every seat answers once, in parallel, with no shared transcript. Best for independent reads with no anchoring.

Respond with ONLY a JSON object (no markdown fences, no explanation) with these fields:
- "workflow": one of "full", "quick", "debate-to-consensus", "fanout"
- "rounds": integer between 1 and 12 (use 1 for "quick" and "fanout")
- "brief": markdown background brief with these sections: ## Goals, ## Key Questions, ## Context, ## Success Criteria, ## Constraints
- "panel": array of 3-5 seat objects, each with:
  - "label": short display name (2-4 words)
  - "persona": 2-4 sentences on their background, expertise and the angle they bring
  - "temperature": 0.0-1.0 (lower = more analytical, higher = more creative)
- "reasoning": one sentence on why this shape and this mix fit the question

Generate the JSON now:`;
  }

  _parseResponse(type, rawText) {
    // Strip markdown code fences if present
    let cleaned = rawText.trim();
    const fenceMatch = cleaned.match(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/);
    if (fenceMatch) {
      cleaned = fenceMatch[1].trim();
    }

    // Try to find JSON object in the text
    const jsonStart = cleaned.indexOf('{');
    const jsonEnd = cleaned.lastIndexOf('}');
    if (jsonStart === -1 || jsonEnd === -1 || jsonEnd <= jsonStart) {
      throw new Error('No valid JSON found in AI response');
    }
    cleaned = cleaned.slice(jsonStart, jsonEnd + 1);

    let parsed;
    try {
      parsed = JSON.parse(cleaned);
    } catch (err) {
      throw new Error(`Failed to parse AI response as JSON: ${err.message}`);
    }

    // Basic shape validation per type
    this._validateShape(type, parsed);
    return parsed;
  }

  _validateShape(type, obj) {
    const validators = {
      persona: () => {
        if (!obj.persona || typeof obj.persona !== 'string') throw new Error('Missing "persona" field');
        if (!obj.label || typeof obj.label !== 'string') throw new Error('Missing "label" field');
      },
      task: () => {
        if (!obj.content || typeof obj.content !== 'string') throw new Error('Missing "content" field');
        if (!obj.name || typeof obj.name !== 'string') throw new Error('Missing "name" field');
      },
      prd: () => {
        if (!obj.content || typeof obj.content !== 'string') throw new Error('Missing "content" field');
      },
      brief: () => {
        if (!obj.brief || typeof obj.brief !== 'string') throw new Error('Missing "brief" field');
      },
      'recurring-task': () => {
        if (!obj.taskName || typeof obj.taskName !== 'string') throw new Error('Missing "taskName" field');
        if (!obj.schedule || typeof obj.schedule !== 'string') throw new Error('Missing "schedule" field');
      },
      'agent-role': () => {
        if (!obj.content || typeof obj.content !== 'string') throw new Error('Missing "content" field');
      },
      'suggest-archetypes': () => {
        if (!Array.isArray(obj.archetypes) || obj.archetypes.length === 0) throw new Error('Missing "archetypes" array');
      },
      // Every field is checked BEFORE anything is handed back: a design the
      // form could only half-apply is a rejected design.
      'council-design': () => {
        if (!COUNCIL_WORKFLOWS.includes(obj.workflow)) {
          throw new Error(`Invalid "workflow" field: must be one of ${COUNCIL_WORKFLOWS.join(', ')}`);
        }
        if (!Number.isInteger(obj.rounds) || obj.rounds < 1 || obj.rounds > 12) {
          throw new Error('Invalid "rounds" field: must be an integer from 1 to 12');
        }
        if (!obj.brief || typeof obj.brief !== 'string') throw new Error('Missing "brief" field');
        if (!Array.isArray(obj.panel) || obj.panel.length === 0) throw new Error('Missing "panel" array');
        for (const seat of obj.panel) {
          if (!seat || typeof seat.label !== 'string' || !seat.label.trim()) {
            throw new Error('Every panel seat needs a "label"');
          }
          if (typeof seat.persona !== 'string' || !seat.persona.trim()) {
            throw new Error('Every panel seat needs a "persona"');
          }
        }
      },
    };
    validators[type]();
  }
}
