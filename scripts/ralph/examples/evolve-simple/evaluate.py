#!/usr/bin/env python3
"""
Example evaluator for evolve mode.
Runs tests with coverage and outputs the JSON protocol.

Output format: {"passed": bool, "score": float, "message": str}
"""
import json
import subprocess
import sys
import re


def main():
    try:
        result = subprocess.run(
            ["npx", "vitest", "run", "--coverage", "--reporter=verbose"],
            capture_output=True,
            text=True,
            timeout=60,
            cwd=".",
        )
    except subprocess.TimeoutExpired:
        print(json.dumps({
            "passed": False,
            "score": 0,
            "message": "Test run timed out after 60s"
        }))
        sys.exit(0)
    except FileNotFoundError:
        print(json.dumps({
            "passed": False,
            "score": 0,
            "message": "vitest not found -- run npm install first"
        }))
        sys.exit(0)

    output = result.stdout + result.stderr

    # Parse coverage percentage from vitest output
    coverage_match = re.search(r"All files\s*\|\s*([\d.]+)", output)
    if coverage_match:
        coverage = float(coverage_match.group(1))
    else:
        coverage = 0.0

    # Check if tests passed
    tests_passed = result.returncode == 0

    score = coverage if tests_passed else coverage * 0.5

    print(json.dumps({
        "passed": tests_passed and coverage >= 80,
        "score": round(score, 2),
        "message": f"Coverage: {coverage}%, tests {'passed' if tests_passed else 'FAILED'}"
    }))


if __name__ == "__main__":
    main()
