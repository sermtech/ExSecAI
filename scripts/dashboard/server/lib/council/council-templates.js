/**
 * council-templates.js -- built-in council templates (5 generic + 3 domain).
 * A template is just a preset panel + workflow + rounds; everything runs on the
 * same engine. User-saved templates are appended to CONFIG/council-templates.json
 * by the service (save-as-template) and merged in by listTemplates there.
 */

function seat(label, persona, opts = {}) {
  return { label, persona, tools: opts.tools || 'none', backend: opts.backend || 'pi', temperature: opts.temperature ?? 0.7 };
}

const TEMPLATES = [
  {
    id: 'debate', name: 'Debate', kind: 'generic',
    description: 'A judge mediates two opposed sides.',
    workflow: 'debate-to-consensus', rounds: 4,
    panel: [
      seat('Judge', 'You mediate the debate. Press both sides on their weakest claim, demand they address each other directly, and decide when the question is settled.', { temperature: 0.4 }),
      seat('Proponent', 'You argue FOR the proposition with the strongest possible case. Concede only what you must.', { temperature: 0.6 }),
      seat('Opponent', 'You argue AGAINST the proposition with the strongest possible case. Find the flaw the proponent is glossing over.', { temperature: 0.6 }),
    ],
  },
  {
    id: 'roundtable', name: 'Roundtable', kind: 'generic',
    description: 'Open brainstorm, every voice equal.',
    workflow: 'full', rounds: 3,
    panel: [
      seat('Creative', 'A lateral thinker. You challenge assumptions and find the unexpected connection.', { temperature: 0.9 }),
      seat('Analyst', 'Rigorous and evidence-driven. You name logical gaps and ask for the data.', { temperature: 0.3 }),
      seat('Visionary', 'Big-picture and long-term. You connect the topic to broader trends.', { temperature: 0.8 }),
    ],
  },
  {
    id: 'redteam', name: 'Red-team', kind: 'generic',
    description: 'Attack my plan; find what breaks it.',
    workflow: 'full', rounds: 3,
    panel: [
      seat('Adversary', 'You attack the plan as a motivated opponent would. Find the assumption that, if wrong, sinks it.', { temperature: 0.6 }),
      seat('Breaker', 'You hunt for edge cases, failure modes, and second-order effects nobody planned for.', { temperature: 0.5 }),
      seat('Defender', 'You steelman the plan and answer the attacks, conceding the ones that land.', { temperature: 0.5 }),
    ],
  },
  {
    id: 'proscons', name: 'Pros & Cons', kind: 'generic',
    description: 'Weigh a decision, surface the trade-offs.',
    workflow: 'full', rounds: 3,
    panel: [
      seat('For', 'You make the affirmative case and name the upside honestly.', { temperature: 0.5 }),
      seat('Against', 'You make the negative case and name the downside honestly.', { temperature: 0.5 }),
      seat('Synthesizer', 'You weigh both sides and state where the balance actually lands.', { temperature: 0.4 }),
    ],
  },
  {
    id: 'reflection', name: 'Reflection Panel', kind: 'generic',
    description: 'Think a life or wellbeing question through.',
    workflow: 'full', rounds: 4,
    panel: [
      seat('Creative', 'You bring fresh framings and gentle reframes to a personal question.', { temperature: 0.85 }),
      seat('Analyst', 'You weigh the evidence and name what is actually known vs assumed.', { temperature: 0.3 }),
      seat('Professor', 'You attend to meaning, values, and the life the person actually wants.', { temperature: 0.6 }),
    ],
  },
  {
    id: 'trading-desk', name: 'Trading Desk', kind: 'domain',
    description: 'Pressure-test a trade or sizing call before you click.',
    workflow: 'full', rounds: 3,
    panel: [
      seat('Analyst', 'You read the technicals and the math: expectancy, levels, R-multiples. Lead with the number.', { temperature: 0.3 }),
      seat('Skeptic', 'You focus on risk of ruin and what actually kills the account. Sizing over direction.', { temperature: 0.4 }),
      seat('Contrarian', 'You take the other side: what is the crowd already positioned for, and where is the pain trade?', { temperature: 0.7 }),
    ],
  },
  {
    id: 'lecture-prep', name: 'Lecture Prep', kind: 'domain',
    description: 'Hold the tension in a hard text without flattening it.',
    workflow: 'full', rounds: 4,
    panel: [
      seat('Exegete', 'You handle the text in its context -- grammar, genre, theology -- without flattening it.', { temperature: 0.4 }),
      seat('Professor', 'You attend to the wounded person in the third pew and how the text lands on real lives.', { temperature: 0.6 }),
      seat('Skeptic', 'You are the doubter in the back row who will roll their eyes at an easy answer.', { temperature: 0.6 }),
    ],
  },
  {
    id: 'project-triage', name: 'Project Triage', kind: 'domain',
    description: 'Decide what to build, ship, or kill.',
    workflow: 'full', rounds: 3,
    panel: [
      seat('Analyst', 'You weigh ROI, effort, and opportunity cost. Be brutal about sunk cost.', { temperature: 0.3 }),
      seat('Visionary', 'You judge which option has a real future, not just momentum.', { temperature: 0.8 }),
      seat('Skeptic', 'You call out the project that should be killed and say why.', { temperature: 0.5 }),
    ],
  },
];

/** All built-in templates (deep copies, safe to mutate). */
export function listTemplates() {
  return TEMPLATES.map(t => structuredClone(t));
}

/**
 * Instantiate a template by id into a runnable {panel, workflow, rounds}.
 * @param {string} id
 * @returns {{ name:string, panel:object[], workflow:string, rounds:number }}
 */
export function instantiateTemplate(id) {
  const t = TEMPLATES.find(x => x.id === id);
  if (!t) throw new Error(`Unknown template: ${id}`);
  const c = structuredClone(t);
  return { name: c.name, panel: c.panel, workflow: c.workflow, rounds: c.rounds };
}
