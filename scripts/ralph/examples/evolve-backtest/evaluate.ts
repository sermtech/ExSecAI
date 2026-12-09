/**
 * Reference evaluator for data-driven evolve projects.
 * Demonstrates composite scoring with multiple weighted objectives.
 *
 * Protocol: outputs a single JSON line to stdout:
 *   {"passed": boolean, "score": number, "message": string}
 *
 * Usage: npx tsx evaluate.ts [--oos]
 *   Default: runs on training data
 *   --oos: runs on out-of-sample data (for final validation)
 *   --both: runs on both, reports both scores
 */

import { execSync } from "child_process";

// -- Configuration ----------------------------------------------------------

const PASS_THRESHOLD = 85; // score >= this triggers loop completion
const PROFIT_CAP = 500;    // profit above this gets diminishing returns
const MIN_TRADES = 10;     // fewer trades than this = degenerate, score 0

// Weights must sum to 1.0
const WEIGHTS = {
  profit: 0.50,
  sharpe: 0.35,
  winRate: 0.10,
  drawdown: 0.05,
};

// -- Scoring ----------------------------------------------------------------

interface BacktestResult {
  profit: number;
  trades: number;
  winRate: number;
  sharpe: number;
  maxDrawdown: number;
}

function computeScore(r: BacktestResult): number {
  // Degenerate case: too few trades = no meaningful strategy
  if (r.trades < MIN_TRADES) return 0;

  // Profit component: linear up to cap, diminishing above
  const profitNorm = Math.min(r.profit / PROFIT_CAP, 1.0);
  const profitScore = profitNorm * 100;

  // Sharpe component: 0-2.0 range mapped to 0-100
  const sharpeScore = Math.min(r.sharpe / 2.0, 1.0) * 100;

  // Win rate component: direct percentage
  const winRateScore = r.winRate;

  // Drawdown component: lower is better, invert
  // 0pts DD = 100 score, 50pts DD = 0 score
  const ddScore = Math.max(0, (1 - r.maxDrawdown / 50)) * 100;

  const composite =
    WEIGHTS.profit * profitScore +
    WEIGHTS.sharpe * sharpeScore +
    WEIGHTS.winRate * winRateScore +
    WEIGHTS.drawdown * ddScore;

  return Math.round(composite * 10) / 10;
}

// -- Main -------------------------------------------------------------------

function runBacktest(dataFile: string): BacktestResult {
  // In a real project, this would import and run the engine directly.
  // For this reference example, we show the subprocess pattern.
  const raw = execSync(`npx tsx src/engine.ts --data ${dataFile} --json`, {
    encoding: "utf-8",
    timeout: 120_000,
  });
  return JSON.parse(raw) as BacktestResult;
}

function main() {
  const args = process.argv.slice(2);
  const useOOS = args.includes("--oos") || args.includes("--both");
  const useTrain = !args.includes("--oos") || args.includes("--both");

  try {
    if (useTrain) {
      const train = runBacktest("data/training.csv");
      const trainScore = computeScore(train);

      if (!useOOS) {
        // Standard evolve evaluation: training data only
        console.log(JSON.stringify({
          passed: trainScore >= PASS_THRESHOLD,
          score: trainScore,
          message: `Profit: ${train.profit}pts | Trades: ${train.trades} | WR: ${train.winRate.toFixed(1)}% | Sharpe: ${train.sharpe.toFixed(3)} | DD: ${train.maxDrawdown}pts`,
        }));
        return;
      }

      // --both mode: report both
      const oos = runBacktest("data/oos.csv");
      const oosScore = computeScore(oos);
      const degradation = trainScore > 0
        ? ((trainScore - oosScore) / trainScore * 100).toFixed(1)
        : "N/A";

      console.log(`[TRAIN] Score: ${trainScore} | ${train.trades} trades | WR: ${train.winRate.toFixed(1)}%`);
      console.log(`[OOS]   Score: ${oosScore} | ${oos.trades} trades | WR: ${oos.winRate.toFixed(1)}%`);
      console.log(`[DEGRADATION] ${degradation}%`);
      console.log(JSON.stringify({
        passed: oosScore >= PASS_THRESHOLD * 0.8, // allow 20% degradation OOS
        score: oosScore,
        message: `OOS: ${oosScore} (train: ${trainScore}, degradation: ${degradation}%)`,
      }));
    }

    if (useOOS && !useTrain) {
      const oos = runBacktest("data/oos.csv");
      const oosScore = computeScore(oos);
      console.log(JSON.stringify({
        passed: oosScore >= PASS_THRESHOLD * 0.8,
        score: oosScore,
        message: `OOS: Profit: ${oos.profit}pts | Trades: ${oos.trades} | WR: ${oos.winRate.toFixed(1)}% | Sharpe: ${oos.sharpe.toFixed(3)}`,
      }));
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.log(JSON.stringify({
      passed: false,
      score: 0,
      message: `Evaluator error: ${msg}`,
    }));
  }
}

main();
