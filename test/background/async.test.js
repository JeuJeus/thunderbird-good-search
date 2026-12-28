import { test } from "node:test";
import assert from "node:assert/strict";
import { sleep, withTimeout, mapLimit, throttle, createQueue } from "../../src/background/async.js";

test("withTimeout passes the answer on, or rejects once the time is up", async () => {
  assert.equal(await withTimeout(Promise.resolve(1), 50), 1);
  await assert.rejects(withTimeout(new Promise(() => {}), 5), /no answer after 5 ms/);
});

test("mapLimit keeps the order and never runs more than the limit at once", async () => {
  let running = 0;
  let most = 0;
  const results = await mapLimit([30, 10, 20, 5, 1], 2, async (ms) => {
    most = Math.max(most, ++running);
    await sleep(ms);
    running--;
    return ms * 2;
  });
  assert.deepEqual(results, [60, 20, 40, 10, 2]);
  assert.equal(most, 2);
  assert.deepEqual(await mapLimit([], 3, async () => 1), []);
});

test("throttle calls once per interval with the latest arguments; cancel drops the call", async () => {
  const calls = [];
  const throttled = throttle((x) => calls.push(x), 10);
  throttled(1);
  throttled(2);
  await sleep(20);
  assert.deepEqual(calls, [2]);
  throttled(3);
  throttled.cancel();
  await sleep(20);
  assert.deepEqual(calls, [2]);
});

test("createQueue runs jobs one after another, past failures", async () => {
  const serially = createQueue();
  const order = [];
  const first = serially(async () => {
    await sleep(10);
    order.push(1);
  });
  const failing = serially(async () => {
    throw new Error("x");
  });
  const third = serially(async () => order.push(3));
  await first;
  await assert.rejects(failing);
  await third;
  assert.deepEqual(order, [1, 3]);
});
