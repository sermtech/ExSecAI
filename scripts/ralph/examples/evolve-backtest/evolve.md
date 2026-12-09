# Evolve: Profitable Trading Strategy

## Goal
Evolve a profitable mean-reversion trading strategy for futures data.
The strategy should achieve a composite score above 85, balancing profit,
risk-adjusted returns (Sharpe), win rate, and drawdown control.

## Verification
npx tsx evaluate.ts

## Constraints
- Only modify src/strategy.ts (the trading logic) and src/features.ts (feature engineering)
- Do NOT modify evaluate.ts, src/engine.ts, src/types.ts, or data files
- Do NOT reduce the training dataset or change the backtest date range
- Every parameter change must have a clear hypothesis (documented in progress.md)
- If a change produces zero trades, revert it immediately -- degenerate strategies score 0

## Context
The project has:
- `src/engine.ts` -- backtesting engine that reads CSV data and runs strategy bar-by-bar
- `src/strategy.ts` -- the strategy file YOU evolve (entry/exit rules, parameters)
- `src/features.ts` -- feature computation (z-scores, RSI, volatility ratios, returns)
- `src/types.ts` -- shared type definitions
- `data/training.csv` -- in-sample data for optimization (the evaluator uses this)
- `data/oos.csv` -- out-of-sample data for final validation (do NOT use during evolve)
- `evaluate.ts` -- the scoring evaluator (composite formula, do NOT modify)

The composite score formula weights multiple objectives:
- Profit contribution (50%): rewards absolute P&L up to a cap
- Sharpe ratio (35%): rewards risk-adjusted returns
- Win rate (10%): rewards consistency
- Drawdown penalty (5%): penalizes large drawdowns

Start by reading the current strategy parameters, understanding the feature set,
then make targeted, hypothesis-driven changes one area at a time.
