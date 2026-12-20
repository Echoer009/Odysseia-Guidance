import { describe, expect, it } from "bun:test";
import type { Client } from "discord.js";
import { createDiscordPort, dateToSnowflake, parseSearchBody } from "./discord-port.ts";

interface RestCall {
  route: string;
  params: URLSearchParams;
}

function fakeClient(responses: unknown[]): { client: Client; calls: RestCall[] } {
  const calls: RestCall[] = [];
  const client = {
    rest: {
      async get(route: string, options: { query: URLSearchParams }) {
        calls.push({ route, params: options.query });
        const next = responses.shift();
        if (next === undefined) throw new Error("测试响应已耗尽");
        return next;
      },
    },
  } as unknown as Client; // 只测 REST 逻辑，不构造真实网关客户端。
  return { client, calls };
}

const SEARCH_MESSAGE = {
  id: "m1",
  channel_id: "t1",
  content: "帖子里的高价值回答",
  timestamp: "2026-01-01T00:00:00.000Z",
  author: { id: "u1", username: "alice", global_name: "爱丽丝", bot: false },
};

const SEARCH_BODY = {
  total_results: 1,
  messages: [[SEARCH_MESSAGE, { ...SEARCH_MESSAGE, id: "m2" }]],
  threads: [{ id: "t1", name: "如何提问" }],
};

describe("DiscordPort.searchMessages", () => {
  it("builds the guild search params with repeated arrays, include_nsfw and min_id", async () => {
    const { client, calls } = fakeClient([SEARCH_BODY]);
    const after = new Date(Date.UTC(2026, 0, 1));
    await createDiscordPort(client).searchMessages("g1", {
      content: "关键词",
      channelIds: ["t1", "t2"],
      authorIds: ["u1"],
      has: ["link"],
      pinned: true,
      limit: 10,
      offset: 5,
      sortBy: "timestamp",
      after,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.route).toBe("/guilds/g1/messages/search");
    const params = calls[0]!.params;
    expect(params.get("include_nsfw")).toBe("true");
    expect(params.get("content")).toBe("关键词");
    expect(params.getAll("channel_id")).toEqual(["t1", "t2"]);
    expect(params.getAll("author_id")).toEqual(["u1"]);
    expect(params.getAll("has")).toEqual(["link"]);
    expect(params.get("pinned")).toBe("true");
    expect(params.get("limit")).toBe("10");
    expect(params.get("offset")).toBe("5");
    expect(params.get("sort_by")).toBe("timestamp");
    expect(params.get("min_id")).toBe("1456074443980800000");
    expect(dateToSnowflake(after)).toBe("1456074443980800000");
  });

  it("omits content for pure filter searches", async () => {
    const { client, calls } = fakeClient([SEARCH_BODY]);
    await createDiscordPort(client).searchMessages("g1", {
      content: "",
      channelIds: ["t1"],
      pinned: true,
    });
    expect(calls[0]!.params.has("content")).toBe(false);
    expect(calls[0]!.params.get("include_nsfw")).toBe("true");
  });

  it("takes the first message of each group and fills thread names", () => {
    const hits = parseSearchBody(SEARCH_BODY, "g1");
    expect(hits).toEqual([
      {
        messageId: "m1",
        channelId: "t1",
        threadName: "如何提问",
        authorId: "u1",
        authorName: "爱丽丝",
        content: "帖子里的高价值回答",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        url: "https://discord.com/channels/g1/t1/m1",
        isBot: false,
        totalResults: 1,
      },
    ]);
  });

  it("retries 202 index-not-ready responses up to three times", async () => {
    const notReady = {
      message: "Index not yet available. Try again later",
      code: 0,
      documents_indexed: 0,
      retry_after: 0.001,
    };
    const { client, calls } = fakeClient([notReady, notReady, notReady, SEARCH_BODY]);
    const hits = await createDiscordPort(client).searchMessages("g1", { content: "x" });
    expect(calls).toHaveLength(4);
    expect(hits.map((hit) => hit.messageId)).toEqual(["m1"]);
  });

  it("throws when the index is still not ready after the retries", async () => {
    const notReady = {
      message: "Index not yet available. Try again later",
      code: 0,
      documents_indexed: 0,
      retry_after: 0,
    };
    const { client, calls } = fakeClient([notReady, notReady, notReady, notReady]);
    await expect(
      createDiscordPort(client).searchMessages("g1", { content: "x" }),
    ).rejects.toThrow("搜索索引未就绪");
    expect(calls).toHaveLength(4);
  });
});
