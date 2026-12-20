import { expect, test } from "bun:test";
import type { HistoryMessage } from "@bg/core";
import { HistoryCache, type HistoryFetcher } from "./history.ts";

function message(id: string, content = `msg-${id}`): HistoryMessage {
  return {
    id,
    authorId: `author-${id}`,
    authorName: `用户${id}`,
    isBot: false,
    content,
    createdAt: new Date(Number(id)),
  };
}

class FakeFetcher implements HistoryFetcher {
  readonly calls: Array<{ channelId: string; limit: number; beforeId?: string }> = [];
  readonly messages = new Map<string, HistoryMessage[]>();

  set(channelId: string, messages: HistoryMessage[]): void {
    this.messages.set(channelId, messages);
  }

  async fetch(
    channelId: string,
    limit: number,
    beforeId?: string,
  ): Promise<HistoryMessage[]> {
    this.calls.push({ channelId, limit, beforeId });
    const all = this.messages.get(channelId) ?? [];
    const eligible =
      beforeId === undefined
        ? all
        : all.filter((item) => BigInt(item.id) < BigInt(beforeId));
    return eligible.slice(-limit);
  }
}

test("缓存足够时命中缓存，不调 API", async () => {
  const fetcher = new FakeFetcher();
  const cache = new HistoryCache(fetcher, { limit: 5 });

  for (let id = 1; id <= 5; id += 1) {
    cache.record("channel", message(String(id)));
  }

  const history = await cache.get("channel", "6");
  expect(history.map((item) => item.id)).toEqual(["1", "2", "3", "4", "5"]);
  expect(fetcher.calls).toEqual([]);
});

test("缓存不足时从最老缓存消息之前补齐", async () => {
  const fetcher = new FakeFetcher();
  fetcher.set(
    "channel",
    [1, 2, 3, 4, 5].map((id) => message(String(id))),
  );
  const cache = new HistoryCache(fetcher, { limit: 5 });

  cache.record("channel", message("4"));
  cache.record("channel", message("5"));

  const history = await cache.get("channel", "6");
  expect(history.map((item) => item.id)).toEqual(["1", "2", "3", "4", "5"]);
  expect(fetcher.calls).toEqual([
    { channelId: "channel", limit: 3, beforeId: "4" },
  ]);
});

test("结果按时间正序，与写入顺序无关", async () => {
  const fetcher = new FakeFetcher();
  const cache = new HistoryCache(fetcher, { limit: 3 });

  cache.record("channel", message("3"));
  cache.record("channel", message("1"));
  cache.record("channel", message("2"));

  const history = await cache.get("channel", "4");
  expect(history.map((item) => item.id)).toEqual(["1", "2", "3"]);
});

test("同 id 更新覆盖旧内容而不是追加", async () => {
  const fetcher = new FakeFetcher();
  const cache = new HistoryCache(fetcher, { limit: 3 });

  cache.record("channel", message("1", "旧内容"));
  cache.record("channel", message("1", "新内容"));

  const history = await cache.get("channel", "2");
  expect(history).toHaveLength(1);
  expect(history[0]?.content).toBe("新内容");
});

test("删除后不再出现在历史里", async () => {
  const fetcher = new FakeFetcher();
  const cache = new HistoryCache(fetcher, { limit: 3 });

  cache.record("channel", message("1"));
  cache.record("channel", message("2"));
  cache.remove("channel", "1");

  const history = await cache.get("channel", "3");
  expect(history.map((item) => item.id)).toEqual(["2"]);
});

test("频道缓存超过上限时按 LRU 淘汰最久未使用的频道", async () => {
  const fetcher = new FakeFetcher();
  const cache = new HistoryCache(fetcher, { limit: 2, maxChannels: 2 });
  fetcher.set("a", [message("1")]);
  fetcher.set("b", [message("2")]);

  cache.record("a", message("1"));
  cache.record("b", message("2"));
  cache.record("c", message("3"));

  expect(cache.cachedChannelCount()).toBe(2);

  await cache.get("a", "9");
  expect(fetcher.calls).toHaveLength(1);
  expect(fetcher.calls[0]?.channelId).toBe("a");

  await cache.get("b", "9");
  expect(fetcher.calls).toHaveLength(2);
});

test("cutoffAt 过滤掉截止时间之前的旧消息，只保留之后的新消息", async () => {
  const toSnowflake = (iso: string) =>
    String(BigInt(Date.parse(iso) - 1420070400000) << 22n);
  const oldId = toSnowflake("2026-12-17T14:00:00Z");
  const newId = toSnowflake("2026-12-17T15:01:00Z");
  const fetcher: HistoryFetcher = {
    async fetch() {
      return [
        { id: oldId, authorId: "u1", authorName: "A", content: "old" },
        { id: newId, authorId: "u2", authorName: "B", content: "new" },
      ];
    },
  };
  const cache = new HistoryCache(fetcher, {
    limit: 10,
    cutoffAt: new Date("2026-12-17T15:00:00Z"),
  });
  cache.record("c1", { id: oldId, authorId: "u1", authorName: "A", content: "old" });
  const result = await cache.get("c1");
  expect(result.map((m) => m.content)).toEqual(["new"]);
});
