import fs from 'fs';
import path from 'path';

// --- Multi-Agent Collaboration Patterns ---

export const COLLABORATION_PATTERNS = {
    SEQUENTIAL: 'sequential',       // Agent A -> Agent B -> Agent C (handoff)
    PARALLEL: 'parallel',           // Multiple agents work simultaneously
    HIERARCHICAL: 'hierarchical',   // Coordinator agent oversees specialists
    CONSENSUS: 'consensus',         // Multiple agents vote on decision
    BRAINSTORM: 'brainstorm',       // Multiple agents contribute ideas
};

export const AGENT_SPECIALIZATION = {
    COORDINATOR: 'coordinator',     // Oversees multi-agent workflows
    PLANNER: 'planner',            // Strategic/tactical decomposition
    EXECUTOR: 'executor',          // Performs the actual work
    REVIEWER: 'reviewer',          // Evaluates quality
    SYNTHESIZER: 'synthesizer',    // Combines multiple inputs
};

// Agent communication structure for handoffs and context sharing
export class AgentCommunication {
    constructor(fromRole, toRole, context, resultType = 'text') {
        this.fromRole = fromRole;
        this.toRole = toRole;
        this.context = context;      // Structured context for next agent
        this.resultType = resultType; // 'text', 'decision', 'analysis', 'plan'
        this.timestamp = new Date().toISOString();
    }

    toPrompt() {
        return `[Agent Communication]
From: ${this.fromRole.toUpperCase()}
Type: ${this.resultType}
Timestamp: ${this.timestamp}

Context:
${this.context}`;
    }
}

// Consensus mechanism for multi-agent decision-making
export class ConsensusVote {
    constructor(decision, agents = []) {
        this.decision = decision;
        this.votes = new Map(); // agent -> { vote: 'yes'|'no'|'abstain', feedback: string }
        this.agents = agents;
        this.createdAt = new Date().toISOString();
    }

    addVote(agentRole, vote, feedback = '') {
        if (!['yes', 'no', 'abstain'].includes(vote)) {
            throw new Error(`Invalid vote: ${vote}. Must be yes, no, or abstain.`);
        }
        this.votes.set(agentRole, { vote, feedback, timestamp: new Date().toISOString() });
    }

    getResult() {
        const yes = Array.from(this.votes.values()).filter(v => v.vote === 'yes').length;
        const no = Array.from(this.votes.values()).filter(v => v.vote === 'no').length;
        const abstain = Array.from(this.votes.values()).filter(v => v.vote === 'abstain').length;

        return {
            decision: this.decision,
            passed: yes > no,
            votes: { yes, no, abstain },
            total: this.votes.size,
            consensus: yes / (yes + no) || 0,
            votes_detail: Object.fromEntries(this.votes),
        };
    }
}

/**
 * Multi-agent task orchestration.
 * @param {string} tasksDir - TASKS directory for output
 * @param {function} spawnSubagent - the spawnSubagent function to use
 */
export class MultiAgentTask {
    constructor(goal, collaborationPattern, tasksDir, spawnSubagent) {
        this.goal = goal;
        this.pattern = collaborationPattern || COLLABORATION_PATTERNS.SEQUENTIAL;
        this.agents = [];
        this.results = [];
        this.context = {};
        this.startedAt = null;
        this.completedAt = null;
        this._tasksDir = tasksDir;
        this._spawnSubagent = spawnSubagent;
    }

    addAgent(role, goal, options = {}) {
        this.agents.push({
            role,
            goal,
            options,
            result: null,
            status: 'pending',
        });
        return this;
    }

    async executeSequential(subagentRegistry = null) {
        console.log(`[MultiAgent] Executing sequential collaboration: ${this.goal}`);
        this.startedAt = Date.now();

        for (let i = 0; i < this.agents.length; i++) {
            const agent = this.agents[i];
            console.log(`  [${i + 1}/${this.agents.length}] Agent (${agent.role}): ${agent.goal}`);

            const prevContext = i > 0 ? this.agents[i - 1].result : this.context;
            const communication = new AgentCommunication(
                i > 0 ? this.agents[i - 1].role : 'coordinator',
                agent.role,
                typeof prevContext === 'string' ? prevContext : JSON.stringify(prevContext),
                agent.options.resultType || 'text'
            );

            const outputDir = path.join(this._tasksDir, '.multiagent', `multiagent-${Date.now()}-${i}`);
            fs.mkdirSync(outputDir, { recursive: true });

            try {
                const result = await this._spawnSubagent(
                    `${agent.goal}\n\n${communication.toPrompt()}`,
                    JSON.stringify(this.context),
                    outputDir,
                    `multiagent-${this.goal.slice(0, 30)}`,
                    agent.options.maxSteps || 30,
                    subagentRegistry
                );

                agent.result = result;
                agent.status = 'completed';
                this.context = result;
            } catch (err) {
                console.log(`[MultiAgent] Agent (${agent.role}) failed: ${err.message}`);
                agent.status = 'failed';
                agent.result = `Error: ${err.message}`;
                break;
            }
        }

        this.completedAt = Date.now();
        return this.getResults();
    }

    async executeParallel(subagentRegistry = null) {
        console.log(`[MultiAgent] Executing parallel collaboration: ${this.goal}`);
        this.startedAt = Date.now();

        await this._runAgentsInParallel(
            this.agents, (agent) => agent.goal,
            'parallel', 30, subagentRegistry
        );

        this.completedAt = Date.now();
        return this.getResults();
    }

    async executeConsensus(subagentRegistry = null, decision) {
        console.log(`[MultiAgent] Executing consensus collaboration: ${decision}`);
        this.startedAt = Date.now();

        const vote = new ConsensusVote(decision, this.agents.map(a => a.role));

        for (const agent of this.agents) {
            console.log(`  [Agent] ${agent.role}: voting on "${decision}"`);

            const outputDir = path.join(this._tasksDir, '.multiagent', `multiagent-consensus-${Date.now()}`);
            fs.mkdirSync(outputDir, { recursive: true });

            const votePrompt = `You are a ${agent.role} agent voting on the following decision:

Decision: ${decision}

Context:
${JSON.stringify(this.context, null, 2)}

Evaluate and vote:
- VOTE: yes/no/abstain (first word)
- FEEDBACK: Your reasoning and concerns

Format your response as:
VOTE: [yes/no/abstain]
FEEDBACK: [Your detailed reasoning]`;

            try {
                const result = await this._spawnSubagent(
                    votePrompt,
                    JSON.stringify(this.context),
                    outputDir,
                    `multiagent-consensus`,
                    10,
                    subagentRegistry
                );

                const lines = result.split('\n');
                const voteLine = lines.find(l => l.toUpperCase().startsWith('VOTE:'));
                const feedbackLine = lines.find(l => l.toUpperCase().startsWith('FEEDBACK:'));

                const voteMatch = voteLine?.match(/VOTE:\s*(yes|no|abstain)/i);
                const feedbackMatch = feedbackLine?.match(/FEEDBACK:\s*(.+)/i);

                const voteValue = voteMatch?.[1]?.toLowerCase() || 'abstain';
                const feedback = feedbackMatch?.[1] || result.slice(0, 200);

                vote.addVote(agent.role, voteValue, feedback);
                agent.result = result;
                agent.status = 'completed';
            } catch (err) {
                console.log(`[MultiAgent] Agent (${agent.role}) failed: ${err.message}`);
                agent.status = 'failed';
                vote.addVote(agent.role, 'abstain', `Agent failed: ${err.message}`);
            }
        }

        this.context.consensusResult = vote.getResult();
        this.completedAt = Date.now();
        return this.getResults();
    }

    /**
     * Create an output directory for a multi-agent phase.
     * @param {string} label - short identifier for the phase
     * @param {number} [index] - optional agent index suffix
     * @returns {string} the created directory path
     */
    _makeOutputDir(label, index) {
        const suffix = index != null ? `-${index}` : '';
        const dir = path.join(this._tasksDir, '.multiagent', `multiagent-${label}-${Date.now()}${suffix}`);
        fs.mkdirSync(dir, { recursive: true });
        return dir;
    }

    /**
     * Spawn a subagent with standard arguments derived from this task.
     * Reduces repetition across execute* methods.
     * @param {string} prompt
     * @param {string} outputDir
     * @param {number} maxSteps
     * @param {object|null} subagentRegistry
     * @returns {Promise<string>}
     */
    _spawn(prompt, outputDir, maxSteps, subagentRegistry) {
        return this._spawnSubagent(
            prompt,
            JSON.stringify(this.context),
            outputDir,
            `multiagent-${this.goal.slice(0, 30)}`,
            maxSteps,
            subagentRegistry
        );
    }

    /**
     * Run agents in parallel, marking each completed or failed.
     * @param {Array} agents - agent objects to execute
     * @param {function} promptFn - (agent) => prompt string
     * @param {string} dirLabel - output directory label prefix
     * @param {number} defaultMaxSteps
     * @param {object|null} subagentRegistry
     * @returns {Promise<Array>} results (null for failed agents)
     */
    async _runAgentsInParallel(agents, promptFn, dirLabel, defaultMaxSteps, subagentRegistry) {
        const promises = agents.map(async (agent, i) => {
            const outputDir = this._makeOutputDir(dirLabel, i);
            try {
                const result = await this._spawn(promptFn(agent), outputDir, agent.options.maxSteps || defaultMaxSteps, subagentRegistry);
                agent.result = result;
                agent.status = 'completed';
                return result;
            } catch (err) {
                console.log(`[MultiAgent] Agent (${agent.role}) failed: ${err.message}`);
                agent.status = 'failed';
                agent.result = `Error: ${err.message}`;
                return null;
            }
        });
        return Promise.all(promises);
    }

    /**
     * Collect results from completed agents into a formatted markdown string.
     * @param {Array} agents
     * @param {string} [headerPrefix=''] - prefix for each section header
     * @returns {string} formatted results (empty string if none completed)
     */
    _formatCompletedResults(agents, headerPrefix = '') {
        return agents
            .filter(a => a.status === 'completed')
            .map(a => `### ${headerPrefix}${a.role}\n${a.result}`)
            .join('\n\n');
    }

    async executeHierarchical(subagentRegistry = null) {
        console.log(`[MultiAgent] Executing hierarchical collaboration: ${this.goal}`);
        this.startedAt = Date.now();

        if (this.agents.length < 2) {
            return this.executeSequential(subagentRegistry);
        }

        const coordinator = this.agents[0];
        const workers = this.agents.slice(1);

        console.log(`  [Coordinator] ${coordinator.role}: planning delegation`);

        const delegationPrompt = `You are the COORDINATOR for a hierarchical multi-agent workflow.

Goal: ${this.goal}

You have ${workers.length} specialist agent(s) available:
${workers.map((w, i) => `  ${i + 1}. ${w.role}: ${w.goal}`).join('\n')}

Create a delegation plan:
1. What each specialist should focus on
2. Key constraints or guidelines for each
3. What information they need from the shared context

Format your plan clearly with a section for each specialist.`;

        try {
            // Phase 1: Coordinator plans the delegation
            const coordPlan = await this._spawn(
                delegationPrompt, this._makeOutputDir('hier-coord'),
                coordinator.options.maxSteps || 15, subagentRegistry
            );
            coordinator.result = coordPlan;
            coordinator.status = 'completed';

            // Phase 2: Workers execute in parallel with coordinator's plan as context
            console.log(`  [Hierarchical] Dispatching ${workers.length} workers in parallel`);
            const workerResults = await this._runAgentsInParallel(
                workers,
                (agent) => `${agent.goal}\n\nYou are working under a coordinator's delegation plan:\n${coordPlan}\n\nFocus on your assigned area and produce concrete results.`,
                'hier-worker', 30, subagentRegistry
            );

            // Phase 3: Coordinator synthesizes all results
            const completedWorkers = this._formatCompletedResults(workers);

            if (!completedWorkers) {
                console.log(`  [Hierarchical] All workers failed; skipping synthesis`);
                this.context = { delegationPlan: coordPlan, workerResults, synthesisSkipped: true };
            } else {
                console.log(`  [Coordinator] Synthesizing worker results`);

                const synthPrompt = `You are the COORDINATOR synthesizing results from your specialist agents.

Original goal: ${this.goal}

Your delegation plan was:
${coordPlan}

Results from specialists:
${completedWorkers}

Synthesize these results into a coherent final output. Highlight agreements, resolve conflicts, and identify any gaps.`;

                const synthesis = await this._spawn(
                    synthPrompt, this._makeOutputDir('hier-synth'),
                    coordinator.options.maxSteps || 20, subagentRegistry
                );

                this.context = { delegationPlan: coordPlan, workerResults, synthesis };
            }
        } catch (err) {
            console.log(`[MultiAgent] Coordinator failed: ${err.message}`);
            coordinator.status = 'failed';
            coordinator.result = `Error: ${err.message}`;
        }

        this.completedAt = Date.now();
        return this.getResults();
    }

    async executeBrainstorm(subagentRegistry = null) {
        console.log(`[MultiAgent] Executing brainstorm collaboration: ${this.goal}`);
        this.startedAt = Date.now();

        // Phase 1: All agents brainstorm in parallel
        const allIdeas = await this._runAgentsInParallel(
            this.agents,
            (agent) => `You are a ${agent.role} agent in a brainstorming session.

Topic: ${this.goal}

Generate creative, diverse ideas. Think outside the box. Don't filter or judge -- quantity over quality at this stage.

Provide your ideas as a numbered list with brief explanations for each.`,
            'brainstorm', 20, subagentRegistry
        );

        // Phase 2: Synthesis pass -- combine and prioritize all ideas
        const completedIdeas = this._formatCompletedResults(this.agents, 'Ideas from ');

        if (!completedIdeas) {
            this.context = { allIdeas, error: 'All brainstorm agents failed' };
        } else {
            const completedCount = this.agents.filter(a => a.status === 'completed').length;
            console.log(`  [Brainstorm] Synthesizing ${completedCount} agents' ideas`);

            const synthPrompt = `You are a synthesizer reviewing ideas from a brainstorming session.

Topic: ${this.goal}

All ideas generated:
${completedIdeas}

Your job:
1. Remove duplicates and merge similar ideas
2. Organize into themes/categories
3. Rank by feasibility and impact
4. Highlight the top 3-5 most promising ideas with reasoning`;

            try {
                const synthesis = await this._spawn(
                    synthPrompt, this._makeOutputDir('brainstorm-synth'),
                    25, subagentRegistry
                );
                this.context = { allIdeas, synthesis };
            } catch (err) {
                console.log(`[MultiAgent] Brainstorm synthesis failed: ${err.message}`);
                this.context = { allIdeas, synthesisError: err.message };
            }
        }

        this.completedAt = Date.now();
        return this.getResults();
    }

    getResults() {
        const failedCount = this.agents.filter(a => a.status === 'failed').length;
        return {
            goal: this.goal,
            pattern: this.pattern,
            overallSuccess: failedCount === 0,
            failedCount,
            agents: this.agents.map(a => ({
                role: a.role,
                goal: a.goal,
                status: a.status,
                resultPreview: typeof a.result === 'string' ? a.result.slice(0, 100) : JSON.stringify(a.result).slice(0, 100),
            })),
            context: this.context,
            durationMs: this.completedAt - this.startedAt,
            completedAt: new Date(this.completedAt).toISOString(),
        };
    }
}

/**
 * Orchestrate multi-agent workflow based on task directives.
 */
export async function orchestrateMultiAgentWorkflow(task, goal, context, tasksDir, spawnSubagent, subagentRegistry = null) {
    const { parseTaskField } = await import('../core/parse-task.js');
    const hasMultiAgentDirective = parseTaskField(task.content, 'Multi Agent') === 'true';
    const collaborationMode = (parseTaskField(task.content, 'Collaboration') || 'sequential').toLowerCase();

    // Explicit opt-out takes precedence over keyword detection
    if (parseTaskField(task.content, 'Multi Agent') === 'false') return null;

    // Only keyword-detect against title/description, not full content (avoids false positives)
    const titleOrDescription = (
        parseTaskField(task.content, 'Title') ||
        parseTaskField(task.content, 'Description') ||
        task.name ||
        ''
    ).toLowerCase();

    /** Check if titleOrDescription contains any of the given keywords. */
    function matchesAny(keywords) {
        return keywords.some(kw => titleOrDescription.includes(kw));
    }

    const shouldUseMultiAgent = hasMultiAgentDirective ||
        matchesAny(['review', 'analyze', 'compare', 'validate', 'brainstorm']);

    if (!shouldUseMultiAgent) return null;

    console.log(`[Coordinator] Starting multi-agent workflow (${collaborationMode})`);

    const multiAgentTask = new MultiAgentTask(goal, collaborationMode, tasksDir, spawnSubagent);

    // Determine agent specializations based on title/description keywords
    if (matchesAny(['plan', 'decompose', 'break down'])) {
        multiAgentTask.addAgent(AGENT_SPECIALIZATION.PLANNER, `Create a detailed plan for: ${goal}`, { maxSteps: 20 });
    }

    if (matchesAny(['execute', 'implement', 'build'])) {
        multiAgentTask.addAgent(AGENT_SPECIALIZATION.EXECUTOR, `Execute the task: ${goal}`, { maxSteps: 30 });
    }

    if (matchesAny(['review', 'validate', 'check'])) {
        multiAgentTask.addAgent(AGENT_SPECIALIZATION.REVIEWER, `Review and validate: ${goal}`, { maxSteps: 15 });
    }

    if (matchesAny(['analyze', 'compare', 'evaluate'])) {
        multiAgentTask.addAgent(AGENT_SPECIALIZATION.SYNTHESIZER, `Synthesize analysis for: ${goal}`, { maxSteps: 25 });
    }

    if (matchesAny(['brainstorm', 'ideate', 'explore'])) {
        multiAgentTask.addAgent(AGENT_SPECIALIZATION.EXECUTOR, `Brainstorm ideas for: ${goal}`, { maxSteps: 20 });
        multiAgentTask.addAgent(AGENT_SPECIALIZATION.SYNTHESIZER, `Synthesize ideas for: ${goal}`, { maxSteps: 20 });
    }

    // Ensure at least executor if no agents added
    if (multiAgentTask.agents.length === 0) {
        multiAgentTask.addAgent(AGENT_SPECIALIZATION.EXECUTOR, goal, { maxSteps: 30 });
    }

    // Execute based on collaboration pattern
    let result;
    try {
        switch (collaborationMode) {
            case COLLABORATION_PATTERNS.PARALLEL:
                result = await multiAgentTask.executeParallel(subagentRegistry);
                break;
            case COLLABORATION_PATTERNS.HIERARCHICAL:
                result = await multiAgentTask.executeHierarchical(subagentRegistry);
                break;
            case COLLABORATION_PATTERNS.BRAINSTORM:
                result = await multiAgentTask.executeBrainstorm(subagentRegistry);
                break;
            case COLLABORATION_PATTERNS.CONSENSUS:
                result = await multiAgentTask.executeConsensus(subagentRegistry, goal);
                break;
            case COLLABORATION_PATTERNS.SEQUENTIAL:
            default:
                result = await multiAgentTask.executeSequential(subagentRegistry);
        }

        console.log(`[Coordinator] Workflow completed successfully (${(result.durationMs / 1000).toFixed(1)}s)`);
        return result;
    } catch (err) {
        console.log(`[Coordinator] Multi-agent workflow failed: ${err.message}`);
        throw err;
    }
}
