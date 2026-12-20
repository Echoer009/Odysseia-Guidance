import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  chunks,
  closeTestDb,
  conversationBlocks,
  createTestDb,
  documents,
  tutorialThreadSettings,
  type Db,
} from "@bg/db";
import type { ReplyInput } from "@bg/core";
import {
  createIlikeLexical,
  createSearchTool,
  filterEntryContent,
  MAX_SEARCH_CALLS_PER_REPLY,
} from "./index.ts";
import {
  detailsResults,
  discordWith,
  fakeEmbedder,
  hit,
  makeInput,
  makeThread,
  vector,
} from "./test-helpers.ts";

let db: Db;

beforeEach(async () => {
  db = await createTestDb();
});

afterEach(async () => {
  await closeTestDb(db);
});

function toolFor(input: ReplyInput, discord = discordWith(async () => [])) {
  const tool = createSearchTool({
    db,
    discord,
    embedder: fakeEmbedder({ alpha: [1, ...new Array<number>(1023).fill(0)] }),
    lexical: createIlikeLexical(db),
  })(input);
  if (!tool) throw new Error("搜索工具未创建");
  return tool;
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
  return result.content.map((content) => content.text ?? "").join("");
}

async function seedTutorial(
  id: number,
  threadId: string | null,
  title: string,
  body: string,
): Promise<void> {
  await db.insert(documents).values({
    id,
    kind: "tutorial",
    externalId: String(id),
    threadId,
    authorId: threadId ? "owner1" : null,
    title,
    content: body,
    metadata: threadId ? { sourceUrl: `https://example.com/${id}` } : {},
  });
  await db.insert(chunks).values({
    id: id + 1000,
    documentId: id,
    chunkIndex: 0,
    text: `${title}\nalpha ${body}`,
    embedding: vector(1),
  });
}

async function seedBlock(
  id: number,
  userId: string,
  text: string,
  startTime: Date,
): Promise<void> {
  await db.insert(conversationBlocks).values({
    id,
    discordId: userId,
    conversationText: text,
    startTime,
    endTime: new Date(startTime.getTime() + 60_000),
    messageCount: 2,
    embedding: vector(1),
  });
}

describe("tutorial search", () => {
  const input = makeInput({
    channel: {
      id: "TH1",
      name: "教程帖",
      kind: "thread",
      parentId: "forum1",
      nsfw: false,
    },
    thread: makeThread("TH1", "教程帖"),
  });

  beforeEach(async () => {
    await seedTutorial(3001, "TH1", "本帖教程", "current content");
    await seedTutorial(3002, "TH2", "别的帖教程", "other content");
    await seedTutorial(3003, null, "基础教程", "base content");
  });

  it("defaults to ISOLATED: only this thread plus the base library", async () => {
    const result = await toolFor(input).execute("call", {
      query: "alpha",
      scope: "tutorial",
    });
    const text = textOf(result);

    expect(text).toContain("本帖教程");
    expect(text).toContain("基础教程");
    expect(text).not.toContain("别的帖教程");
    expect(text).toContain("[来自此帖子作者的教程]");
    expect(text).toContain("[来自官方知识库的补充信息]");
    expect(text).toContain("https://example.com/3001");
    expect(text).toContain("当你在回答中提及这篇教程时");
  });

  it("PRIORITY sees every tutorial but keeps this thread's docs first", async () => {
    await db
      .insert(tutorialThreadSettings)
      .values({ threadId: "TH1", searchMode: "PRIORITY" });

    const result = await toolFor(input).execute("call", {
      query: "alpha",
      scope: "tutorial",
    });
    const text = textOf(result);

    expect(text).toContain("本帖教程");
    expect(text).toContain("基础教程");
    expect(text).toContain("别的帖教程");
    expect(text.indexOf("本帖教程")).toBeLessThan(text.indexOf("基础教程"));
  });
});

describe("world book search", () => {
  it("returns filtered general/member JSON content inside the world_book wrapper", async () => {
    await db.insert(documents).values({
      id: 4001,
      kind: "general",
      externalId: "general-1",
      title: "社区知识",
      content: "alpha",
      metadata: { category: "设定" },
    });
    await db.insert(chunks).values({
      id: 5001,
      documentId: 4001,
      chunkIndex: 0,
      text: '社区知识\n{"name":"小类","discord_id":"123","desc":"未提供","keep":"alpha 内容"}',
      embedding: vector(1),
    });

    const result = await toolFor(makeInput()).execute("call", {
      query: "alpha",
      scope: "world_book",
    });
    const text = textOf(result);

    expect(text).toContain("<world_book_context>");
    expect(text).toContain("alpha 内容");
    expect(text).toContain("分类: 设定");
    expect(text).not.toContain("discord_id");
    expect(text).not.toContain("未提供");
    expect(detailsResults(result.details)).toHaveLength(1);
  });

  it("strips backend fields, 未提供 and empty values from JSON entries", () => {
    const filtered = filterEntryContent(
      JSON.stringify({
        name: "小类",
        discord_id: "123",
        price: 99,
        desc: "未提供",
        empty: "",
        ok: "保留",
      }),
    );
    expect(filtered).toBeDefined();
    expect(filtered).not.toContain("discord_id");
    expect(filtered).not.toContain("price");
    expect(filtered).not.toContain("未提供");
    expect(filtered).not.toContain("empty");
    expect(filtered).toContain("保留");
  });

  it("drops non-JSON lines that are empty after the colon", () => {
    const filtered = filterEntryContent("名字: 小类\nbackground: \nprice: 10\n正常行");
    expect(filtered).toBe("名字: 小类\n正常行");
  });
});

describe("memory search", () => {
  it("only returns the current user's older blocks, never the latest or other users'", async () => {
    await seedBlock(1, "u1", "用户一很久以前的 alpha 记忆", new Date("2025-12-30T00:00:00Z"));
    await seedBlock(2, "u1", "用户一最新的 alpha 记忆", new Date("2025-12-31T23:59:00Z"));
    await seedBlock(3, "u2", "别的用户的 alpha 秘密", new Date("2025-12-31T00:00:00Z"));

    const result = await toolFor(makeInput()).execute("call", {
      query: "alpha",
      scope: "memory",
    });
    const results = detailsResults<{ id: number }>(result.details);
    const text = textOf(result);

    expect(results.map((block) => block.id)).toEqual([1]);
    expect(text).toContain("用户一很久以前的 alpha 记忆");
    expect(text).not.toContain("最新的 alpha");
    expect(text).not.toContain("别的用户的 alpha 秘密");
    expect(text).toContain("的对话]");
  });
});

describe("channel search", () => {
  it("puts current-channel hits first and dedupes hits returned by the guild search", async () => {
    const calls: (string[] | undefined)[] = [];
    const tool = toolFor(
      makeInput({ channel: { id: "c1", name: "general", kind: "text", nsfw: false } }),
      discordWith(async (_guildId, query) => {
        calls.push(query.channelIds);
        if (query.channelIds) {
          return [
            hit({ messageId: "m1", content: "当前频道一", url: "https://d/1" }),
            hit({ messageId: "m2", content: "两边都有", url: "https://d/2" }),
          ];
        }
        return [
          hit({ messageId: "m2", content: "两边都有", url: "https://d/2" }),
          hit({ messageId: "m3", content: "只在全服", url: "https://d/3" }),
        ];
      }),
    );

    const result = await tool.execute("call", { query: "alpha", scope: "channel" });
    const results = detailsResults<{ messageId: string }>(result.details);

    expect(calls).toEqual([["c1"], undefined]);
    expect(results.map((item) => item.messageId)).toEqual(["m1", "m2", "m3"]);
    expect(textOf(result).indexOf("当前频道一")).toBeLessThan(textOf(result).indexOf("只在全服"));
  });
});

describe("search 调用上限", () => {
  it("同一条回复超过 3 次后不再真搜，回提示让模型直接答", async () => {
    let fetches = 0;
    const tool = toolFor(
      makeInput(),
      discordWith(async () => {
        fetches += 1;
        return [hit({ messageId: "m1", content: "alpha 命中", url: "https://d/1" })];
      }),
    );

    for (let i = 0; i < MAX_SEARCH_CALLS_PER_REPLY; i += 1) {
      await tool.execute("call", { query: "alpha", scope: "channel" });
    }
    const capped = await tool.execute("call", { query: "alpha", scope: "channel" });

    expect(fetches).toBe(MAX_SEARCH_CALLS_PER_REPLY * 2);
    expect(textOf(capped)).toContain("别再搜了");
    expect(detailsResults(capped.details)).toEqual([]);
  });

  it("换个 ReplyInput 重新计数", async () => {
    const first = toolFor(makeInput(), discordWith(async () => []));
    for (let i = 0; i < MAX_SEARCH_CALLS_PER_REPLY; i += 1) {
      await first.execute("call", { query: "alpha", scope: "channel" });
    }
    expect(textOf(await first.execute("call", { query: "alpha", scope: "channel" }))).toContain(
      "别再搜了",
    );

    const second = toolFor(makeInput({ author: { id: "u2", displayName: "小红" } }), discordWith(async () => []));
    expect(
      textOf(await second.execute("call", { query: "alpha", scope: "channel" })),
    ).not.toContain("别再搜了");
  });
});
