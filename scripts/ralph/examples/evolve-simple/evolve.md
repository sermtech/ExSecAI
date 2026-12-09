# Evolve: Improve Test Coverage

## Goal
Increase test coverage of the workspace module to at least 80% line coverage
with meaningful tests that verify actual behavior.

## Verification
python evaluate.py

## Constraints
- Do not modify production code in src/ unless fixing a genuine bug
- Use the existing test framework (vitest)
- Keep test files in tests/ directory

## Context
The workspace has a simple math utility module in src/math.ts with add, subtract,
multiply, divide, and factorial functions. Currently has minimal tests.
