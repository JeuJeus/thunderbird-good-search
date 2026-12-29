import { test } from "node:test";
import assert from "node:assert/strict";
import { sleep, withTimeout, mapLimit, throttle, createQueue } from "../../src/background/async.ts";
import { recorder } from "../fakes/recorder.ts";

test("withTimeout passes the answer on, or rejects once the time is up", async () => {
  assert.equal(await withTimeout(Promise.resolve(1), 50), 1);
  await assert.rejects(withTimeout(new Promise<never>(() => undefined), 5), /no answer after 5 ms/);
});

test("mapLimit keeps the order and never runs more than the limit at once", async () => {
  const running = recorder<number>();
  const results = await mapLimit([30, 10, 20, 5, 1], 2, async (ms) => {
    running.add(1);
    await sleep(ms);
    running.add(-1);
    return ms * 2;
  });
  assert.deepEqual(results, [60, 20, 40, 10, 2]);
  const counts = running.all().map((_, i, all) => all.slice(0, i + 1).reduce((sum, step) => sum + step, 0));
  assert.equal(Math.max(...counts), 2);
  assert.deepEqual(await mapLimit([], 3, () => Promise.resolve(1)), []);
});

test("throttle calls once per interval with the latest arguments; cancel drops the call", async () => {
  const calls = recorder<number>();
  const throttled = throttle((x: number) => {
    calls.add(x);
  }, 10);
  throttled.call(1);
  throttled.call(2);
  await sleep(20);
  assert.deepEqual(calls.all(), [2]);
  throttled.call(3);
  throttled.cancel();
  await sleep(20);
  assert.deepEqual(calls.all(), [2]);
});

test("createQueue runs jobs one after another, past failures", async () => {
  const serially = createQueue();
  const order = recorder<number>();
  const first = serially(async () => {
    await sleep(10);
    order.add(1);
  });
  const failing = serially(() => Promise.reject(new Error("x")));
  const third = serially(() => {
    order.add(3);
  });
  await first;
  await assert.rejects(failing);
  await third;
  assert.deepEqual(order.all(), [1, 3]);
});
