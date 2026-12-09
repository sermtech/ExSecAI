import assert from "node:assert/strict";
import test from "node:test";
import { forEach, parallel, type DurableStep } from "../src/runtime/automation-definition.js";

function fakeStep(stepNames: string[]): DurableStep & { sleepCalls: string[] } {
  return {
    sleepCalls: [],
    async run<T>(config: { name: string }, fn: () => Promise<T> | T): Promise<T> {
      stepNames.push(config.name);
      return fn();
    },
    async sleep(name: string): Promise<void> {
      this.sleepCalls.push(name);
    },
  };
}

test("forEach runs items serially when concurrency is absent (one meaning: default to one)", async () => {
  const stepNames: string[] = [];
  let active = 0;
  let maximumActive = 0;
  const step = fakeStep(stepNames);

  const results = await forEach(step, "research", ["a", "b", "c"], async (item) => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return item.toUpperCase();
  });

  assert.deepEqual(results, ["A", "B", "C"]);
  assert.equal(maximumActive, 1);
  assert.deepEqual(stepNames, ["research[0]", "research[1]", "research[2]"]);
});

test("forEach bounds concurrent durable item work when concurrency is present", async () => {
  const stepNames: string[] = [];
  let active = 0;
  let maximumActive = 0;
  const step = fakeStep(stepNames);

  const results = await forEach(
    step,
    "research",
    ["one", "two", "three"],
    async (item) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return item.toUpperCase();
    },
    { concurrency: 2 },
  );

  assert.deepEqual(results, ["ONE", "TWO", "THREE"]);
  assert.equal(maximumActive, 2);
  assert.deepEqual(stepNames, ["research[0]", "research[1]", "research[2]"]);
});

test("forEach rejects a non-positive or non-integer concurrency", async () => {
  const step = fakeStep([]);
  await assert.rejects(
    forEach(step, "research", ["a"], async (item) => item, { concurrency: 0 }),
    /positive integer/,
  );
  await assert.rejects(
    forEach(step, "research", ["a"], async (item) => item, { concurrency: 2.5 }),
    /positive integer/,
  );
});

test("parallel runs every branch through a durable step and gathers results in order", async () => {
  const stepNames: string[] = [];
  const step = fakeStep(stepNames);

  const results = await parallel(
    step,
    "fanout",
    [
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return "first";
      },
      async () => "second",
      async () => "third",
    ],
  );

  assert.deepEqual(results, ["first", "second", "third"]);
  assert.deepEqual(stepNames, ["fanout[0]", "fanout[1]", "fanout[2]"]);
});

test("parallel propagates a branch rejection while other branches still ran", async () => {
  const stepNames: string[] = [];
  const step = fakeStep(stepNames);

  const branches = [
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return "ok";
    },
    async () => {
      throw new Error("branch exploded");
    },
    async () => "also-ran",
  ];

  await assert.rejects(parallel(step, "fanout", branches), /branch exploded/);
  assert.equal(stepNames.length, 3);
});

test("parallel with zero branches resolves to an empty array", async () => {
  const step = fakeStep([]);
  assert.deepEqual(await parallel(step, "empty", []), []);
});