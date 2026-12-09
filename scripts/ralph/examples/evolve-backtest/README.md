# Evolve Backtest Example

Reference template for data-driven evolve projects (trading strategies, ML models,
optimization problems). Derived from a real evolve loop that improved a futures
trading strategy from score -47.1 to 87.5 across 7 iterations.

## What This Shows

- **Composite scoring**: weighted formula balancing multiple objectives (profit, Sharpe, win rate, drawdown)
- **Train/test split**: evolve on training data, validate on out-of-sample
- **Constraint locking**: only the strategy file is open for evolution; evaluator and engine are locked
- **Degenerate case handling**: zero-trade strategies score 0 instead of crashing
- **OOS validation**: `--both` flag for post-evolve out-of-sample check

## Files

| File | Purpose |
|------|---------|
| `evolve.md` | Goal file -- what the agent should optimize and what it cannot touch |
| `evaluate.ts` | Composite scoring evaluator with weighted objectives |
| This README | Explains the pattern |

## This Is a Pattern, Not a Runnable Project

This example does not include data files or a backtest engine. It shows the
**structure and patterns** for building your own data-driven evolve project.

To make it runnable, you would need:
1. A `src/engine.ts` that reads CSV data and runs a strategy bar-by-bar
2. A `src/strategy.ts` with tunable parameters (the file the agent evolves)
3. A `src/features.ts` with computed features (z-scores, indicators, etc.)
4. Training and OOS data in `data/`

## Lessons From Production Use

These lessons come from a real 7-iteration evolve loop on eNQ futures data:

**Composite scoring beats single metrics.** A strategy that maximizes profit alone
will often have terrible risk characteristics. The weighted formula forces the agent
to balance competing objectives.

**Lock everything except what should evolve.** The Constraints section in evolve.md
explicitly lists files the agent must NOT modify. Without this, the agent will
"improve" the score by weakening the evaluator.

**Handle degenerate cases.** If the agent removes all entry conditions, it gets
zero trades. The evaluator must return score=0 for this case, not crash or return
NaN. Otherwise the ratchet has no floor.

**Set the passed threshold carefully.** `passed: true` triggers early loop
completion. In our real run, the loop stopped at score 72.1 because the threshold
was set too low. We had to raise it to 85 and restart. Set it to your actual
target, not an intermediate milestone.

**Save models after evolve.** Create a `saved-models/` directory (git-ignored)
and copy the evolved strategy + dependencies after each successful evolve run.
Each snapshot should be self-contained and runnable independently.

**Use --both for OOS validation.** After the evolve loop completes, run the
evaluator with `--both` to check out-of-sample performance. Expect 10-30%
score degradation. If degradation exceeds 40%, the strategy is likely overfit.

## Score Progression (Real Example)

| Iter | Score | Profit | Trades | Win Rate | Sharpe | DD    | Status |
|------|-------|--------|--------|----------|--------|-------|--------|
| 0    | -47.1 | -236   | 312    | 45.2%    | -0.31  | 89.5  | baseline |
| 1    | 45.3  | 301    | 143    | 62.9%    | 0.298  | 42.0  | KEPT   |
| 2    | 72.1  | 504    | 105    | 71.4%    | 0.448  | 27.5  | KEPT   |
| 3    | 75.2  | 500    | 80     | 76.3%    | 0.556  | 26.5  | KEPT   |
| 4    | 78.0  | 501    | 71     | 83.1%    | 0.645  | 23.3  | KEPT   |
| 5    | 79.3  | 497    | 66     | 83.3%    | 0.714  | 21.8  | KEPT   |
| 6    | 84.0  | 511    | 56     | 85.7%    | 0.889  | 16.0  | KEPT   |
| 7    | 87.5  | 517    | 55     | 89.1%    | 1.015  | 7.5   | KEPT   |

All 7 iterations were kept (no reverts). The agent progressively traded quality
over quantity -- fewer trades, higher win rate, better risk-adjusted returns.
