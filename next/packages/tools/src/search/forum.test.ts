import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { closeTestDb, createTestDb, documents, type Db } from "@bg/db";
import { chunks } from "@bg/db";
import { createIlikeLexical, createSearchTool, type SearchResult } from "./index.ts";
import { detailsResults, discordWith, fakeEmbedder, hit, makeInput, vector } from "./test-helpers.ts";

let db: Db;

beforeEach(async () => {
  db = await createTestDb();
});

afterEach(async () => {
  await closeTestDb(db);
});

interface SeedThread {
  id: number;
  threadId: string;
  title: string;
  authorId: string;
  forumName: string;
  createdAt: string;
  chunks: { id: number; text: string; embedding: string }[];
}

async function seedThread(thread: SeedThread): Promise<void> {
  await db.insert(documents).values({
    id: thread.id,
    kind: "forum_thread",
    externalId: thread.threadId,
    guildId: "g1",
    channelId: "forum1",
    threadId: thread.threadId,
    authorId: thread.authorId,
    title: thread.title,
    content: thread.chunks.map((chunk) => chunk.text).join("\n"),
    metadata: {
      forumName: thread.forumName,
      categoryName: thread.forumName,
      authorName: `作者${thread.authorId}`,
      createdAt: thread.createdAt,
    },
  });
  await db.insert(chunks).values(
    thread.chunks.map((chunk, index) => ({
      id: chunk.id,
      documentId: thread.id,
      chunkIndex: index,
      text: chunk.text,
      embedding: chunk.embedding,
    })),
  );
}

function toolFor(discord = discordWith(async () => [])) {
  const tool = createSearchTool({
    db,
    discord,
    embedder: fakeEmbedder({ alpha: [1, ...new Array<number>(1023).fill(0)] }),
    lexical: createIlikeLexical(db),
  })(makeInput());
  if (!tool) throw new Error("搜索工具未创建");
  return tool;
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
  return result.content.map((content) => content.text ?? "").join("");
}

function resultsOf(result: { details: unknown }): SearchResult[] {
  return detailsResults<SearchResult>(result.details);
}

async function seedDefaultThreads(): Promise<void> {
  await seedThread({
    id: 100,
    threadId: "T1",
    title: "帖子一",
    authorId: "111",
    forumName: "插件区",
    createdAt: "2026-01-02T00:00:00Z",
    chunks: [
      { id: 1, text: "帖子一\nfirst chunk alpha", embedding: vector(1) },
      { id: 2, text: "帖子一\nsecond chunk alpha", embedding: vector(0.8, 0.6) },
    ],
  });
  await seedThread({
    id: 101,
    threadId: "T2",
    title: "帖子二",
    authorId: "222",
    forumName: "教程区",
    createdAt: "2026-02-10T00:00:00Z",
    chunks: [
      { id: 3, text: "帖子二\nanother alpha", embedding: vector(0.9, 0.43589) },
    ],
  });
  await seedThread({
    id: 102,
    threadId: "T3",
    title: "帖子三",
    authorId: "111",
    forumName: "插件区",
    createdAt: "2026-03-01T00:00:00Z",
    chunks: [{ id: 4, text: "帖子三\nthird alpha", embedding: vector(0.8, 0.6) }],
  });
}

describe("forum search", () => {
  it("fuses index and Discord results, dedupes the same thread and ranks both-path hits first", async () => {
    await seedDefaultThreads();
    const tool = toolFor(
      discordWith(async () => [
        hit({
          messageId: "m-t1",
          channelId: "T1",
          threadName: "帖子一",
          content: "Discord 里也命中了帖子一",
          url: "https://discord.com/channels/g1/T1/m-t1",
        }),
        hit({
          messageId: "m-t4",
          channelId: "c9",
          content: "只在 Discord 命中",
          url: "https://discord.com/channels/g1/c9/m-t4",
        }),
      ]),
    );

    const result = await tool.execute("call", { query: "alpha", scope: "forum" });
    const results = resultsOf(result);

    expect(results[0]?.threadId).toBe("T1");
    expect(results.filter((item) => item.threadId === "T1")).toHaveLength(1);
    expect(results).toHaveLength(4);
    expect(results[0]?.url).toBe("https://discord.com/channels/g1/T1");
    expect(textOf(result)).toContain("https://discord.com/channels/g1/T1");
  });

  it("aggregates all chunks of one thread and keeps the best snippet", async () => {
    await seedThread({
      id: 200,
      threadId: "T1",
      title: "聚合帖",
      authorId: "111",
      forumName: "插件区",
      createdAt: "2026-01-02T00:00:00Z",
      chunks: [
        { id: 10, text: "聚合帖\nfirst chunk alpha", embedding: vector(1) },
        { id: 11, text: "聚合帖\nsecond chunk alpha", embedding: vector(0.8, 0.6) },
      ],
    });
    await seedThread({
      id: 201,
      threadId: "T2",
      title: "另一个帖",
      authorId: "222",
      forumName: "教程区",
      createdAt: "2026-02-10T00:00:00Z",
      chunks: [{ id: 12, text: "另一个帖\nalpha", embedding: vector(0.7, 0.714) }],
    });

    const result = await toolFor().execute("call", { query: "alpha", scope: "forum" });
    const results = resultsOf(result);

    expect(results.filter((item) => item.threadId === "T1")).toHaveLength(1);
    expect(results[0]?.snippet).toContain("first chunk");
    expect(results).toHaveLength(2);
  });

  it("applies category, author and inclusive Beijing-date filters", async () => {
    await seedDefaultThreads();
    // 每次 execute 都是独立的一条回复（search 工具有「每条回复最多 3 次」的上限）。
    const byCategory = resultsOf(
      await toolFor().execute("call", {
        query: "alpha",
        scope: "forum",
        category_name: "插件",
      }),
    );
    expect(byCategory.map((item) => item.threadId).sort()).toEqual(["T1", "T3"]);

    const byAuthor = resultsOf(
      await toolFor().execute("call", {
        query: "alpha",
        scope: "forum",
        author_id: "<@111>",
      }),
    );
    expect(byAuthor.map((item) => item.threadId).sort()).toEqual(["T1", "T3"]);

    const byDate = resultsOf(
      await toolFor().execute("call", {
        query: "alpha",
        scope: "forum",
        start_date: "2026-02-01",
        end_date: "2026-02-28",
      }),
    );
    expect(byDate.map((item) => item.threadId)).toEqual(["T2"]);

    const combined = resultsOf(
      await toolFor().execute("call", {
        query: "alpha",
        scope: "forum",
        category_name: "插件",
        author_id: "111",
        start_date: "2026-03-01",
      }),
    );
    expect(combined.map((item) => item.threadId)).toEqual(["T3"]);
  });

  it("drops vector hits beyond the cosine distance threshold and says so when nothing is left", async () => {
    await seedThread({
      id: 300,
      threadId: "T1",
      title: "太远了",
      authorId: "111",
      forumName: "插件区",
      createdAt: "2026-01-02T00:00:00Z",
      chunks: [{ id: 20, text: "没有任何关键词", embedding: vector(0, 1) }],
    });

    const result = await toolFor().execute("call", { query: "alpha", scope: "forum" });

    expect(resultsOf(result)).toHaveLength(0);
    expect(textOf(result)).toContain("没有找到相关帖子");
    expect(textOf(result)).toContain("不要编造");
  });

  it("still returns index results when the Discord search fails", async () => {
    await seedDefaultThreads();
    const tool = toolFor(
      discordWith(async () => {
        throw new Error("discord down");
      }),
    );

    const result = await tool.execute("call", { query: "alpha", scope: "forum" });
    const results = resultsOf(result);

    expect(results.length).toBeGreaterThan(0);
    expect(results.every((item) => item.url.startsWith("https://discord.com/channels/"))).toBe(
      true,
    );
  });
});
