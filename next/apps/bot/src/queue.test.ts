import { expect, test } from "bun:test";
import { ChannelQueue } from "./queue.ts";

/** 队列只依赖 promise，刷几轮微任务就能观察到「是否已经轮到」。 */
async function flushMicrotasks(rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

test("同频道最多 2 个任务并发", async () => {
  const queue = new ChannelQueue(10, 2);
  const release = Promise.withResolvers<void>();
  let started = 0;

  const tasks = Array.from({ length: 4 }, () =>
    queue.run("channel", async () => {
      started += 1;
      await release.promise;
    }),
  );

  await flushMicrotasks();
  expect(started).toBe(2);
  expect(queue.activeIn("channel")).toBe(2);

  release.resolve();
  await Promise.all(tasks);
  expect(started).toBe(4);
  expect(queue.activeIn("channel")).toBe(0);
  expect(queue.pendingChannels).toBe(0);
});

test("跨频道并发", async () => {
  const queue = new ChannelQueue(10, 2);
  const gate = Promise.withResolvers<void>();
  const aStarted = Promise.withResolvers<void>();
  const bStarted = Promise.withResolvers<void>();

  const a = queue.run("a", async () => {
    aStarted.resolve();
    await gate.promise;
  });
  const b = queue.run("b", async () => {
    bStarted.resolve();
    await gate.promise;
  });

  await Promise.all([aStarted.promise, bStarted.promise]);
  gate.resolve();
  await Promise.all([a, b]);
});

test("全局并发上限为 5", async () => {
  const queue = new ChannelQueue(5, 2);
  const release = Promise.withResolvers<void>();
  const fiveStarted = Promise.withResolvers<void>();
  let started = 0;

  const tasks = Array.from({ length: 12 }, (_, index) =>
    queue.run(`channel-${index}`, async () => {
      started += 1;
      if (started === 5) fiveStarted.resolve();
      await release.promise;
    }),
  );

  await fiveStarted.promise;
  await flushMicrotasks();
  expect(started).toBe(5);

  release.resolve();
  await Promise.all(tasks);
  expect(started).toBe(12);
  expect(queue.activeCount).toBe(0);
});

test("前一个任务失败不会卡住同频道后续任务", async () => {
  const queue = new ChannelQueue(5, 1);
  const order: string[] = [];

  const failed = queue.run("channel", async () => {
    order.push("failed");
    throw new Error("boom");
  });
  const next = queue.run("channel", async () => {
    order.push("next");
  });

  await expect(failed).rejects.toThrow("boom");
  await next;
  expect(order).toEqual(["failed", "next"]);
});
