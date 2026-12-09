import fs from "fs";

const MAX_FAILURES = 3;

interface StoryFailureEntry {
  failures: number;
  failedIterations: number[];
  blocked: boolean;
}

type StoryState = Record<string, StoryFailureEntry>;

export function loadStoryState(statePath: string): StoryState {
  if (!fs.existsSync(statePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf-8"));
  } catch {
    return {};
  }
}

function saveStoryState(statePath: string, state: StoryState): void {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf-8");
}

export function recordFailure(statePath: string, storyId: string, iteration: number): void {
  const state = loadStoryState(statePath);
  if (!state[storyId]) {
    state[storyId] = { failures: 0, failedIterations: [], blocked: false };
  }
  state[storyId].failures += 1;
  state[storyId].failedIterations.push(iteration);
  if (state[storyId].failures >= MAX_FAILURES) {
    state[storyId].blocked = true;
  }
  saveStoryState(statePath, state);
}

export function recordSuccess(statePath: string, storyId: string): void {
  const state = loadStoryState(statePath);
  if (state[storyId]) {
    state[storyId].failures = 0;
    state[storyId].failedIterations = [];
    state[storyId].blocked = false;
  }
  saveStoryState(statePath, state);
}

export function isBlocked(statePath: string, storyId: string): boolean {
  const state = loadStoryState(statePath);
  return state[storyId]?.blocked === true;
}

export function getBlockedStories(statePath: string): string[] {
  const state = loadStoryState(statePath);
  return Object.entries(state)
    .filter(([, entry]) => entry.blocked)
    .map(([id]) => id);
}
