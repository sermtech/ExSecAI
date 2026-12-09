---
Status: pending
Priority: 2
Agent: health-synthesizer
Pattern: Parallel
Max Subagents: 3
Max Concurrency: 3
Max Steps Per Subagent: 7
Schedule: weekly Sunday 20:00
Deliverables: health-report-weekly.md, wellness-trends.txt
Notes: Parallel multi-agent pattern. Three agents analyze fitness, nutrition, sleep independently then synthesize results.
---

## Personal Health Tracking (Parallel Multi-Agent)

### Description
Comprehensive weekly health analysis combining fitness, nutrition, and sleep data. Three independent agents analyze their domain simultaneously, then results are synthesized into a unified health report.

**What it does:**
1. Agent 1 (Fitness Analyst): Analyzes activity, steps, workouts, heart rate
2. Agent 2 (Nutrition Analyst): Reviews meals, hydration, calorie intake
3. Agent 3 (Sleep Analyst): Examines sleep duration, quality, consistency
4. All three run at the same time
5. Synthesis combines insights into one comprehensive report

**Run Time:** Every Sunday at 8:00 PM
**Execution Model:** All agents run in parallel (not sequential)

### Why Parallel Pattern?

**Parallel Execution** is ideal because:
- Three agents analyze independent data (fitness, nutrition, sleep)
- No agent depends on another's output
- All three can run simultaneously (faster than sequential)
- Results naturally combine at the end
- Typical execution: 5-7 minutes total (vs 15+ if sequential)

### Visual Flow

```
Task: Weekly Health Analysis
  |
  +----> [Agent: Fitness]      (analyzes steps, workouts, HR)
  |
  +----> [Agent: Nutrition]    (analyzes meals, hydration, calories)  ---|
  |                                                                      |
  +----> [Agent: Sleep]        (analyzes sleep quality, duration)   ----+---> [Synthesizer] -> Final Report
```

### Output Format

**Individual Agent Reports (generated in parallel):**

Agent 1 - Fitness:
```
FITNESS ANALYSIS - Week of Feb 3-9

Activity Summary:
- Total Steps: 52,340 (Goal: 50,000) - EXCEEDED by 2,340
- Active Minutes: 285 (Goal: 150) - EXCEEDED by 135
- Workouts: 4 (Goal: 3) - EXCEEDED
- Avg Heart Rate: 72 bpm (healthy)

Trends:
- Upward trend in activity (consistent improvement)
- Monday was lowest (35K steps) - recovery day
- Weekend spike: 18K steps Saturday hiking
```

Agent 2 - Nutrition:
```
NUTRITION ANALYSIS - Week of Feb 3-9

Daily Intake Summary:
- Average Calories: 2,150 (Target: 2,200) - GOOD
- Protein: 95g daily (Goal: 100g) - CLOSE
- Hydration: 2.1L daily (Goal: 2.5L) - NEEDS IMPROVEMENT
- Vegetables: 3 servings daily average (Goal: 5) - IMPROVE

Notable Days:
- Wed: High sodium (restaurant meal)
- Fri: Excellent balance (home cooking)
- Weekend: More desserts (ok for maintenance)
```

Agent 3 - Sleep:
```
SLEEP ANALYSIS - Week of Feb 3-9

Sleep Statistics:
- Average Duration: 7.2 hours (Good: 7-9 hours) - GOOD
- Consistency: Variable (Mon-Fri: 7h, Sat: 9h, Sun: 6.5h)
- Sleep Quality: 78% (Good)
- Wake-ups per night: 1.4 average

Concerns:
- Sunday sleep short (pre-week anxiety?)
- Monday recovery needed (catch-up)
- Caffeine after 3 PM affects sleep quality
```

**Synthesized Report (combined results):**

```
=== WEEKLY HEALTH SYNTHESIS - Feb 3-9, 2026 ===

OVERALL WELLNESS SCORE: 78/100 (Good)
Status: On track with minor improvements needed

KEY ACHIEVEMENTS:
- Exceeded activity goals (52K steps)
- Strong 4-workout week
- Good sleep quantity (7.2h average)

AREAS FOR IMPROVEMENT:
- Hydration below target (increase to 2.5L)
- Vegetable intake low (3 vs goal of 5)
- Sleep consistency needs work (range 6.5-9h)
- Reduce sodium (Wed high at restaurant)

INTEGRATED INSIGHTS:
- High activity + good sleep = positive recovery trend
- Nutrition supports fitness gains (good protein)
- Hydration is limiting factor (not enough water)

THIS WEEK'S FOCUS:
1. Increase water intake to 2.5L daily
2. Add vegetables to 2 more meals
3. Shift caffeine cutoff to 2 PM for better sleep

TREND ANALYSIS:
- Last 4 weeks: Overall improving trend
- Consistency most important for next month
- Current trajectory: Very positive

RECOMMENDATIONS:
- Continue current workout frequency (4/week is optimal)
- Build hydration habit (set phone reminders)
- Plan vegetable portions for week meals
```

### Parameter Explanation

- **Pattern: Parallel** - Agents execute simultaneously
- **Max Subagents: 3** - Three agents (fitness, nutrition, sleep)
- **Max Concurrency: 3** - All three run at same time
- **Max Steps Per Subagent: 7** - Each agent has 7 steps for analysis
- **Schedule: weekly Sunday 20:00** - Every Sunday at 8 PM
- **Agent: health-synthesizer** - Main agent that orchestrates synthesis

### How Parallel Execution Works

Traditional sequential: Fitness (5min) -> Nutrition (5min) -> Sleep (5min) = 15 min
With parallel: Fitness (5min) + Nutrition (5min) + Sleep (5min) = 5 min (all at once)

### Customization

1. Adjust Schedule to your preferred day/time
2. Add fourth agent (Mental Health) if desired
3. Change Max Subagents to 4+ for more dimensions
4. Modify goals in agent configurations
5. Adjust synthesizer logic to emphasize different metrics

### Next Steps

1. Create/configure three agents:
   - fitness-analyzer (steps, workouts, HR data)
   - nutrition-analyzer (meals, hydration, calories)
   - sleep-analyzer (sleep duration, quality)
2. Connect data sources (fitness tracker, nutrition app, sleep monitor)
3. Run first manual test to verify parallel execution
4. Review synthesis output quality
5. Adjust agent instructions based on first run
6. Enable recurring schedule

### Monitoring Parallel Execution

Check logs to verify parallelism:
- Start time same for all three agents
- End time within 1 minute of each other
- Synthesis runs after all three complete

### Troubleshooting

- Agents running sequentially instead of parallel? Check Max Concurrency = Max Subagents
- Missing data from one agent? Check that data source connection
- Slow execution? Reduce Max Steps Per Subagent from 7 to 5
- Synthesis missing insights? Add more detailed instructions to synthesizer

---

## Implementation Checklist

- [ ] Three agents created and configured
- [ ] Data sources connected (fitness tracker, nutrition app, sleep monitor)
- [ ] Max Concurrency set to 3 (enables parallelism)
- [ ] First manual run completed
- [ ] All three agents executed in parallel (verified in logs)
- [ ] Synthesis output is coherent and useful
- [ ] Schedule set to preferred time
- [ ] Recurring schedule enabled
- [ ] Weekly review of health trends established
