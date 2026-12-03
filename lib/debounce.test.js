import { test } from "node:test";
import assert from "node:assert/strict";
import { debounce } from "./debounce.js";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("a burst of calls runs the function once, after the last call", async () => {
  let runs = 0;
  const debounced = debounce(() => { runs += 1; }, 30);
  debounced("a");
  debounced("ab");
  debounced("abc");
  assert.equal(runs, 0);
  await wait(70);
  assert.equal(runs, 1);
});

test("the function receives the arguments of the last call only", async () => {
  const seen = [];
  const debounced = debounce((value) => { seen.push(value); }, 20);
  debounced("first");
  debounced("second");
  await wait(50);
  assert.deepEqual(seen, ["second"]);
});

test("a call after the wait runs the function again", async () => {
  let runs = 0;
  const debounced = debounce(() => { runs += 1; }, 20);
  debounced();
  await wait(50);
  debounced();
  await wait(50);
  assert.equal(runs, 2);
});

test("cancel drops the pending call", async () => {
  let runs = 0;
  const debounced = debounce(() => { runs += 1; }, 20);
  debounced();
  debounced.cancel();
  await wait(50);
  assert.equal(runs, 0);
});

test("cancel after the function ran is harmless", async () => {
  let runs = 0;
  const debounced = debounce(() => { runs += 1; }, 10);
  debounced();
  await wait(30);
  debounced.cancel();
  assert.equal(runs, 1);
});
