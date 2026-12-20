import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { and, asc, eq } from "drizzle-orm";
import {
  backfillStatus,
  chunks,
  closeTestDb,
  createTestDb,
  documents,
  processedThreads,
  type Db,
} from "@bg/db";
import type {
  DiscordPort,
  DiscordSearchHit,
  DiscordSearchQuery,
  Embedder,
  ForumChannelInfo,
  ForumThreadInfo,
} from "@bg/core";
import {
  createForumIndexer,
  type ForumIndexer,
  type ForumMessageEvent,
} from "./indexer.ts";

interface FakeMessage {
  messageId: string;
  guildId: string;
  threadId: string;
  forumId: string;
  authorId: string;
  authorName: string;
  content: string;
  createdAt: Date;
  isBot: boolean;
  pinned: boolean;
  hasLink: boolean;
  hasAttachment: boolean;
}

interface ArchivedPage {
  forumId: string;
  before?: Date;
  threads: ForumThreadInfo[];
  hasMore: boolean;
  nextBefore?: Date;
}

class FakeDiscord implements DiscordPort {
  forums: ForumChannelInfo[] = [];
  threads = new Map<string, ForumThreadInfo>();
  starters = new Map<string, string>();
  messages: FakeMessage[] = [];
  active = new Set<string>();
  archivePages: ArchivedPage[] = [];
  archiveRequests: { forumId: string; before?: Date }[] = [];
  throwAfterArchiveCalls: number | undefined;
  abort: AbortController | undefined;
  threadFetches = new Map<string, number>();
  starterFetches = 0;
  starterFetchesByThread = new Map<string, number>();
  memberFetches = 0;
  searchCalls: DiscordSearchQuery[] = [];
  totalResultsFor: ((query: DiscordSearchQuery) => number | undefined) | undefined;

  async searchMessages(guildId: string, query: DiscordSearchQuery): Promise<DiscordSearchHit[]> {
    this.searchCalls.push({ ...query });
    const matches = this.messages.filter((message) => {
      if (message.guildId !== guildId) return false;
      if (query.channelIds && !query.channelIds.includes(message.threadId)) return false;
      if (query.authorIds && !query.authorIds.includes(message.authorId)) return false;
      if (query.pinned && !message.pinned) return false;
      if (query.has?.includes("link") && !message.hasLink) return false;
      if (query.has?.includes("file") && !message.hasAttachment) return false;
      if (query.content && !message.content.includes(query.content)) return false;
      return true;
    });
    const offset = query.offset ?? 0;
    const limit = query.limit ?? 25;
    const totalResults = this.totalResultsFor?.(query);
    return matches.slice(offset, offset + limit).map((message) => ({
      messageId: message.messageId,
      channelId: message.threadId,
      threadName: this.threads.get(message.threadId)?.title,
      authorId: message.authorId,
      authorName: message.authorName,
      content: message.content,
      createdAt: message.createdAt,
      url: `https://discord.com/channels/${message.guildId}/${message.threadId}/${message.messageId}`,
      isBot: message.isBot,
      totalResults,
    }));
  }

  async fetchMessages(): Promise<never[]> {
    return [];
  }

  threadMessageCalls: { threadId: string; before?: string }[] = [];

  async fetchThreadMessages(threadId: string, opts: { before?: string; limit?: number } = {}) {
    this.threadMessageCalls.push({ threadId, before: opts.before });
    const ordered = this.messages
      .filter((message) => message.threadId === threadId)
      .sort(
        (left, right) =>
          right.createdAt.getTime() - left.createdAt.getTime() ||
          right.messageId.localeCompare(left.messageId),
      );
    const start = opts.before
      ? ordered.findIndex((message) => message.messageId === opts.before) + 1
      : 0;
    return ordered.slice(start, start + (opts.limit ?? 100)).map((message) => ({
      messageId: message.messageId,
      authorId: message.authorId,
      authorName: message.authorName,
      isBot: message.isBot,
      content: message.content,
      createdAt: message.createdAt,
      pinned: message.pinned,
      hasLink: message.hasLink,
      hasAttachment: message.hasAttachment,
    }));
  }

  async fetchMember(guildId: string, userId: string) {
    this.memberFetches += 1;
    return {
      id: userId,
      displayName: "帖主阿明",
      username: "owner",
      avatarUrl: "",
      roleNames: [],
      joinedAt: new Date("2025-01-01T00:00:00Z"),
    };
  }

  async sendDm(): Promise<boolean> {
    return false;
  }

  async sendToChannel(): Promise<void> {}

  async listForumChannels(guildId: string): Promise<ForumChannelInfo[]> {
    return this.forums.filter((forum) => forum.guildId === guildId);
  }

  async listActiveThreads(guildId: string): Promise<ForumThreadInfo[]> {
    return [...this.active]
      .map((id) => this.threads.get(id))
      .filter((thread): thread is ForumThreadInfo => thread !== undefined && thread.guildId === guildId);
  }

  async listArchivedThreads(forumId: string, before?: Date) {
    this.archiveRequests.push({ forumId, before });
    if (
      this.throwAfterArchiveCalls !== undefined &&
      this.archiveRequests.length > this.throwAfterArchiveCalls
    ) {
      this.abort?.abort();
      throw new Error("模拟中断");
    }
    const page = this.archivePages.find(
      (candidate) =>
        candidate.forumId === forumId &&
        ((candidate.before === undefined && before === undefined) ||
          (candidate.before !== undefined &&
            before !== undefined &&
            candidate.before.getTime() === before.getTime())),
    );
    if (!page) return { threads: [], hasMore: false };
    return { threads: page.threads, hasMore: page.hasMore, nextBefore: page.nextBefore };
  }

  async fetchStarterContent(threadId: string): Promise<string | undefined> {
    this.starterFetches += 1;
    this.starterFetchesByThread.set(
      threadId,
      (this.starterFetchesByThread.get(threadId) ?? 0) + 1,
    );
    return this.starters.get(threadId);
  }

  async fetchThread(threadId: string): Promise<ForumThreadInfo | undefined> {
    this.threadFetches.set(threadId, (this.threadFetches.get(threadId) ?? 0) + 1);
    return this.threads.get(threadId);
  }
}

const forumMain: ForumChannelInfo = {
  id: "f1",
  guildId: "g1",
  name: "综合论坛",
  categoryId: "cat1",
  categoryName: "社区",
  nsfw: true,
};

const forumExcluded: ForumChannelInfo = {
  id: "f2",
  guildId: "g1",
  name: "水区",
  categoryId: "cat1",
  categoryName: "社区",
  nsfw: false,
};

function makeThread(
  id: string,
  title: string,
  overrides: Partial<ForumThreadInfo> = {},
): ForumThreadInfo {
  return {
    id,
    parentId: "f1",
    guildId: "g1",
    title,
    tags: ["教程"],
    ownerId: "owner",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    archived: false,
    messageCount: 8,
    ...overrides,
  };
}

const starterText = "首楼正文。".repeat(400);
const shortText = "太短了";
const ownerLong = "这是帖主的长回复。".repeat(6);
const pinnedOwnerLong = "帖主自己置顶的长公告。".repeat(3);
const linkText = "这个链接很有用 https://example.com";
const fileText = "附件说明在这里，内容也够长了吧再加一点啊啊啊";
const botText = "我是 bot 发的链接 https://example.com";

function makeMessage(
  messageId: string,
  overrides: Partial<FakeMessage> = {},
): FakeMessage {
  return {
    messageId,
    guildId: "g1",
    threadId: "t1",
    forumId: "f1",
    authorId: "user1",
    authorName: "路人",
    content: "普通消息",
    createdAt: new Date("2026-01-02T00:00:00Z"),
    isBot: false,
    pinned: false,
    hasLink: false,
    hasAttachment: false,
    ...overrides,
  };
}

function createFake(): FakeDiscord {
  const fake = new FakeDiscord();
  fake.forums = [forumMain, forumExcluded];
  const thread = makeThread("t1", "如何提问");
  const excludedThread = makeThread("t9", "水帖", { parentId: "f2" });
  fake.threads.set(thread.id, thread);
  fake.threads.set(excludedThread.id, excludedThread);
  fake.starters.set("t1", starterText);
  fake.starters.set("t9", "水区首楼");
  fake.active.add("t1");
  fake.active.add("t9");
  fake.messages = [
    makeMessage("t1", {
      authorId: "owner",
      authorName: "帖主阿明",
      content: starterText,
    }),
    makeMessage("m-owner-long", {
      authorId: "owner",
      authorName: "帖主阿明",
      content: ownerLong,
    }),
    makeMessage("m-owner-short", {
      authorId: "owner",
      authorName: "帖主阿明",
      content: shortText,
    }),
    makeMessage("m-pinned", {
      authorId: "mod",
      authorName: "管理员",
      content: "置顶公告",
      pinned: true,
    }),
    makeMessage("m-pinned-owner", {
      authorId: "owner",
      authorName: "帖主阿明",
      content: pinnedOwnerLong,
      pinned: true,
    }),
    makeMessage("m-link", {
      content: linkText,
      hasLink: true,
    }),
    makeMessage("m-short-link", {
      content: "短链接 https://x",
      hasLink: true,
    }),
    makeMessage("m-file", {
      content: fileText,
      hasAttachment: true,
    }),
    makeMessage("m-bot", {
      authorId: "bot1",
      authorName: "机器人",
      content: botText,
      isBot: true,
      hasLink: true,
    }),
  ];
  return fake;
}

let db: Db;
let fake: FakeDiscord;
let embeddingBatches: string[][];
let embedder: Embedder;

function makeIndexer(overrides: { excludedForumIds?: string[] } = {}): ForumIndexer {
  return createForumIndexer(
    {
      db,
      discord: fake,
      embedder,
      guildIds: ["g1"],
      ...overrides,
    },
    { debounceMs: 5 },
  );
}

beforeEach(async () => {
  db = await createTestDb();
  fake = createFake();
  embeddingBatches = [];
  embedder = {
    async embed(texts) {
      embeddingBatches.push([...texts]);
      return texts.map((text) => {
        const vector = new Array<number>(1024).fill(0);
        vector[0] = text.length;
        return vector;
      });
    },
  };
});

afterEach(async () => {
  await closeTestDb(db);
});

async function docsFor(threadId: string) {
  return db
    .select()
    .from(documents)
    .where(and(eq(documents.threadId, threadId)))
    .orderBy(asc(documents.kind), asc(documents.externalId));
}

async function chunkRows(documentId: number) {
  return db
    .select()
    .from(chunks)
    .where(eq(chunks.documentId, documentId))
    .orderBy(asc(chunks.chunkIndex));
}

describe("indexThread", () => {
  it("writes the starter and high-value posts in the agreed document format", async () => {
    const indexer = makeIndexer();
    await indexer.indexThread("t1");

    const rows = await docsFor("t1");
    expect(rows).toHaveLength(6);

    const starter = rows.find((row) => row.kind === "forum_thread");
    expect(starter).toMatchObject({
      externalId: "t1",
      guildId: "g1",
      channelId: "f1",
      threadId: "t1",
      authorId: "owner",
      title: "如何提问",
      content: starterText,
    });
    expect(starter!.metadata).toEqual({
      tags: ["教程"],
      forumName: "综合论坛",
      categoryName: "社区",
      authorName: "帖主阿明",
      createdAt: "2026-01-01T00:00:00.000Z",
      messageCount: 8,
      contentHash: expect.any(String),
    });

    const posts = new Map(
      rows.filter((row) => row.kind === "forum_post").map((row) => [row.externalId, row]),
    );
    expect([...posts.keys()].sort()).toEqual([
      "m-file",
      "m-link",
      "m-owner-long",
      "m-pinned",
      "m-pinned-owner",
    ]);
    expect(posts.get("m-owner-long")!.metadata).toMatchObject({
      reason: "owner",
      authorName: "帖主阿明",
      createdAt: "2026-01-02T00:00:00.000Z",
      url: "https://discord.com/channels/g1/t1/m-owner-long",
    });
    expect(posts.get("m-pinned")!.metadata.reason).toBe("pinned");
    expect(posts.get("m-pinned-owner")!.metadata.reason).toBe("pinned");
    expect(posts.get("m-link")!.metadata.reason).toBe("link");
    expect(posts.get("m-file")!.metadata.reason).toBe("file");
    expect(posts.get("m-owner-long")!.channelId).toBe("f1");
    expect(posts.get("m-owner-long")!.threadId).toBe("t1");

    const starterChunks = await chunkRows(starter!.id);
    expect(starterChunks.length).toBeGreaterThan(1);
    for (const chunk of starterChunks) {
      expect(chunk.text.startsWith("如何提问\n")).toBe(true);
      expect(typeof chunk.embedding).toBe("string");
      expect(chunk.embedding!.startsWith("[")).toBe(true);
    }
    const allChunks = await db.select().from(chunks);
    expect(allChunks).toHaveLength(embeddingBatches.flat().length);

    const processed = await db
      .select()
      .from(processedThreads)
      .where(eq(processedThreads.threadId, "t1"));
    expect(processed).toHaveLength(1);
  });

  it("does not re-embed unchanged content but rebuilds chunks after the starter is edited", async () => {
    const indexer = makeIndexer();
    await indexer.indexThread("t1");
    const textsBefore = (await db.select().from(chunks).orderBy(asc(chunks.id))).map(
      (chunk) => chunk.text,
    );

    embeddingBatches = [];
    await indexer.indexThread("t1");
    expect(embeddingBatches).toEqual([]);
    const textsAfter = (await db.select().from(chunks).orderBy(asc(chunks.id))).map(
      (chunk) => chunk.text,
    );
    expect(textsAfter).toEqual(textsBefore);

    fake.starters.set("t1", "改写后的首楼。" + "完全不同的新内容。".repeat(300));
    embeddingBatches = [];
    await indexer.indexThread("t1");
    expect(embeddingBatches.flat().length).toBeGreaterThan(0);
    const rebuilt = (await db.select().from(chunks).orderBy(asc(chunks.id))).map(
      (chunk) => chunk.text,
    );
    expect(rebuilt).not.toEqual(textsBefore);
    expect(rebuilt.some((text) => text.startsWith("如何提问\n改写后的首楼。"))).toBe(true);
  });

  it("deletes all documents when the starter is gone", async () => {
    const indexer = makeIndexer();
    await indexer.indexThread("t1");
    expect((await docsFor("t1")).length).toBeGreaterThan(0);

    fake.starters.delete("t1");
    await indexer.indexThread("t1");

    expect(await docsFor("t1")).toEqual([]);
    expect(await db.select().from(processedThreads)).toEqual([]);
  });

  it("deletes thread documents on thread delete", async () => {
    const indexer = makeIndexer();
    await indexer.indexThread("t1");
    await indexer.onThreadDelete("t1");
    expect(await docsFor("t1")).toEqual([]);
    expect(await db.select().from(processedThreads)).toEqual([]);
  });

  it("merges repeated create events for the same thread into one reindex", async () => {
    const indexer = makeIndexer();
    const first = indexer.onThreadCreate({ id: "t1" });
    const second = indexer.onThreadCreate({ id: "t1" });
    expect(first).toBe(second);
    await Promise.all([first, second]);
    expect(fake.threadFetches.get("t1")).toBe(1);
  });
});

function facts(overrides: Partial<ForumMessageEvent> = {}): ForumMessageEvent {
  return {
    messageId: "m-new",
    guildId: "g1",
    threadId: "t1",
    forumId: "f1",
    threadTitle: "如何提问",
    threadOwnerId: "owner",
    authorId: "user1",
    authorName: "路人",
    content: "普通消息",
    createdAt: new Date("2026-03-01T00:00:00Z"),
    isBot: false,
    pinned: false,
    hasLink: false,
    hasAttachment: false,
    ...overrides,
  };
}

describe("realtime events", () => {
  it("adds high-value messages incrementally and removes them on edit/delete", async () => {
    const indexer = makeIndexer();

    await indexer.onMessage(
      facts({ messageId: "m-owner-new", authorId: "owner", content: "新增长回复。".repeat(10) }),
    );
    const ownerDoc = await db
      .select()
      .from(documents)
      .where(and(eq(documents.kind, "forum_post"), eq(documents.externalId, "m-owner-new")));
    expect(ownerDoc).toHaveLength(1);
    expect(ownerDoc[0]!.metadata.reason).toBe("owner");
    expect(ownerDoc[0]!.metadata.url).toBe(
      "https://discord.com/channels/g1/t1/m-owner-new",
    );

    await indexer.onMessage(facts({ messageId: "m-short-new", content: "不够长" }));
    await indexer.onMessage(
      facts({ messageId: "m-bot-new", content: "bot 的长消息。".repeat(10), isBot: true }),
    );
    expect(
      await db.select().from(documents).where(eq(documents.externalId, "m-short-new")),
    ).toEqual([]);
    expect(
      await db.select().from(documents).where(eq(documents.externalId, "m-bot-new")),
    ).toEqual([]);

    await indexer.onMessage(
      facts({
        messageId: "m-link-new",
        content: "分享一个链接 https://example.com/a",
        hasLink: true,
      }),
    );
    const linkDoc = await db
      .select()
      .from(documents)
      .where(and(eq(documents.kind, "forum_post"), eq(documents.externalId, "m-link-new")));
    expect(linkDoc[0]!.metadata.reason).toBe("link");

    await indexer.onMessageUpdate(
      facts({ messageId: "m-owner-new", authorId: "owner", content: "改短了" }),
    );
    expect(
      await db.select().from(documents).where(eq(documents.externalId, "m-owner-new")),
    ).toEqual([]);

    await indexer.onMessageDelete({ threadId: "t1", messageId: "m-link-new" });
    expect(
      await db.select().from(documents).where(eq(documents.externalId, "m-link-new")),
    ).toEqual([]);
  });

  it("reindexes the thread when its starter message is edited", async () => {
    const indexer = makeIndexer();
    await indexer.onMessageUpdate(facts({ messageId: "t1" }));
    expect(fake.threadFetches.get("t1")).toBe(1);
  });

  it("cleans up thread documents when the starter message is deleted", async () => {
    const indexer = makeIndexer();
    await indexer.indexThread("t1");
    await indexer.onMessageDelete({ threadId: "t1", messageId: "t1" });
    expect(await docsFor("t1")).toEqual([]);
  });

  it("does not index excluded forums", async () => {
    const indexer = makeIndexer({ excludedForumIds: ["f2"] });
    await indexer.onMessage(
      facts({
        threadId: "t9",
        forumId: "f2",
        messageId: "m-excluded",
        authorId: "owner",
        content: "被排除频道的长回复。".repeat(5),
      }),
    );
    expect(await docsFor("t9")).toEqual([]);

    fake.threadFetches.clear();
    await indexer.runBackfill();
    expect(fake.threadFetches.get("t9")).toBeUndefined();
  });
});

describe("runBackfill", () => {
  const bookmark = new Date("2026-02-01T00:00:00Z");

  function setupArchivedThreads(): void {
    fake.active.clear();
    const second = makeThread("t2", "第二个帖子", { archived: true });
    const third = makeThread("t3", "第三个帖子", { archived: true });
    fake.threads.set(second.id, second);
    fake.threads.set(third.id, third);
    fake.starters.set("t2", "第二个帖子首楼");
    fake.starters.set("t3", "第三个帖子首楼");
    fake.archivePages = [
      { forumId: "f1", threads: [second], hasMore: true, nextBefore: bookmark },
      { forumId: "f1", before: bookmark, threads: [third], hasMore: false },
    ];
  }

  it("resumes from the bookmark after an interrupted page and skips processed unchanged threads", async () => {
    const indexer = makeIndexer();
    setupArchivedThreads();
    await indexer.indexThread("t2");

    fake.threadFetches.clear();
    fake.starterFetchesByThread.clear();
    fake.memberFetches = 0;
    fake.searchCalls = [];
    fake.archiveRequests = [];
    embeddingBatches = [];

    const controller = new AbortController();
    fake.abort = controller;
    fake.throwAfterArchiveCalls = 1;
    await expect(indexer.runBackfill({ signal: controller.signal })).rejects.toThrow("模拟中断");

    const [status] = await db
      .select()
      .from(backfillStatus)
      .where(eq(backfillStatus.channelId, "f1"));
    expect(status?.isComplete).toBe(false);
    expect(status?.oldestKnownTimestamp?.getTime()).toBe(bookmark.getTime());
    // t2 已处理且有首楼文档：回填不取首楼、不搜高价值消息，零 Discord 调用。
    expect(fake.threadFetches.get("t2")).toBeUndefined();
    expect(fake.starterFetchesByThread.get("t2")).toBeUndefined();
    expect(fake.starterFetchesByThread.size).toBe(0);
    expect(fake.memberFetches).toBe(0);
    expect(fake.searchCalls).toEqual([]);
    expect(embeddingBatches).toEqual([]);

    fake.throwAfterArchiveCalls = undefined;
    fake.searchCalls = [];
    embeddingBatches = [];
    await indexer.runBackfill();

    const [completed] = await db
      .select()
      .from(backfillStatus)
      .where(eq(backfillStatus.channelId, "f1"));
    expect(completed?.isComplete).toBe(true);
    expect(fake.threadFetches.get("t2")).toBeUndefined();
    expect(fake.threadFetches.get("t3")).toBeUndefined();
    expect(fake.starterFetchesByThread.get("t2")).toBeUndefined();
    expect(fake.starterFetchesByThread.get("t3")).toBe(1);
    expect((await docsFor("t3")).length).toBeGreaterThan(0);
    expect(embeddingBatches.flat().every((text) => text.startsWith("第三个帖子\n"))).toBe(true);

    const f1Requests = fake.archiveRequests.filter((request) => request.forumId === "f1");
    expect(f1Requests.map((request) => request.before?.getTime())).toEqual([
      undefined,
      bookmark.getTime(),
      bookmark.getTime(),
    ]);
  });

  it("reads archived threads by message list instead of search", async () => {
    const indexer = makeIndexer();
    setupArchivedThreads();
    fake.messages = [
      makeMessage("t3-owner", {
        threadId: "t3",
        authorId: "owner",
        content: "帖主自己的重点发言，需要足够长才能过五十字的门槛。" + "补充内容。".repeat(8),
        createdAt: new Date("2026-01-03T01:00:00Z"),
      }),
      makeMessage("t3-pin", {
        threadId: "t3",
        pinned: true,
        content: "置顶",
        createdAt: new Date("2026-01-03T02:00:00Z"),
      }),
      makeMessage("t3-link", {
        threadId: "t3",
        hasLink: true,
        content: "看这个链接 https://example.com/a 很有用",
        createdAt: new Date("2026-01-03T03:00:00Z"),
      }),
      makeMessage("t3-plain", {
        threadId: "t3",
        content: "普通聊天不会入库",
        createdAt: new Date("2026-01-03T04:00:00Z"),
      }),
    ];
    fake.searchCalls = [];
    fake.threadMessageCalls = [];

    await indexer.runBackfill();

    expect(fake.threadMessageCalls.some((call) => call.threadId === "t3")).toBe(true);
    expect(fake.searchCalls).toEqual([]);
    const posts = (await docsFor("t3"))
      .filter((document) => document.kind === "forum_post")
      .map((document) => document.externalId)
      .sort();
    expect(posts).toEqual(["t3-link", "t3-owner", "t3-pin"]);
  });

  it("splits backfill thread batches at 50 channels", async () => {
    const indexer = makeIndexer();
    fake.active.clear();
    fake.forums = [forumMain];
    fake.archivePages = [];
    fake.starters.clear();
    fake.messages = [];
    for (let index = 0; index < 51; index += 1) {
      const thread = makeThread(`bulk-${index}`, `批量帖子 ${index}`);
      fake.threads.set(thread.id, thread);
      fake.active.add(thread.id);
    }

    await indexer.runBackfill();

    const pinnedCalls = fake.searchCalls.filter((query) => query.pinned === true);
    expect(pinnedCalls.map((query) => query.channelIds?.length).sort((a, b) => a! - b!)).toEqual([
      1,
      50,
    ]);
    expect(pinnedCalls.every((query) => (query.channelIds?.length ?? 0) <= 50)).toBe(true);
    expect(fake.starterFetchesByThread.size).toBe(51);
    expect(await db.select().from(documents)).toEqual([]);
  });

  it("splits owner queries to keep combined channel_id + author_id within 80", async () => {
    const indexer = makeIndexer();
    fake.active.clear();
    fake.forums = [forumMain];
    fake.archivePages = [];
    fake.starters.clear();
    fake.messages = [];
    for (let index = 0; index < 45; index += 1) {
      const thread = makeThread(`owner-${index}`, `帖主帖子 ${index}`, {
        ownerId: `owner-${index}`,
      });
      fake.threads.set(thread.id, thread);
      fake.active.add(thread.id);
    }

    await indexer.runBackfill();

    const ownerCalls = fake.searchCalls.filter(
      (query) => query.authorIds !== undefined && query.pinned !== true && query.has === undefined,
    );
    expect(
      ownerCalls.map((query) => query.authorIds?.length).sort((a, b) => a! - b!),
    ).toEqual([5, 40]);
    expect(
      ownerCalls.every(
        (query) =>
          (query.authorIds?.length ?? 0) <= 40 &&
          (query.channelIds?.length ?? 0) <= 50 &&
          (query.authorIds?.length ?? 0) + (query.channelIds?.length ?? 0) <= 80,
      ),
    ).toBe(true);
  });

  it("splits a channel batch in half after the offset limit is exceeded", async () => {
    const indexer = makeIndexer();
    fake.active.clear();
    fake.forums = [forumMain];
    fake.archivePages = [];
    fake.starters.clear();
    fake.messages = [makeMessage("m-huge-pin", { threadId: "split-0", pinned: true })];
    for (let index = 0; index < 4; index += 1) {
      const thread = makeThread(`split-${index}`, `拆分帖子 ${index}`);
      fake.threads.set(thread.id, thread);
      fake.active.add(thread.id);
    }
    fake.totalResultsFor = (query) =>
      query.pinned === true && query.channelIds?.length === 4 ? 12_000 : undefined;

    await indexer.runBackfill();

    const pinnedCalls = fake.searchCalls.filter(
      (query) => query.pinned === true && (query.offset ?? 0) === 0,
    );
    expect(pinnedCalls.map((query) => query.channelIds?.length)).toEqual([4, 2, 2]);
  });

  it("maps batch results back to their own threads", async () => {
    const indexer = makeIndexer();
    fake.active.clear();
    fake.forums = [forumMain];
    fake.archivePages = [];
    fake.starters.set("thread-a", "首楼 A");
    fake.starters.set("thread-b", "首楼 B");
    fake.threads.set(
      "thread-a",
      makeThread("thread-a", "帖子 A", { ownerId: "owner-a" }),
    );
    fake.threads.set(
      "thread-b",
      makeThread("thread-b", "帖子 B", { ownerId: "owner-b" }),
    );
    fake.active.add("thread-a");
    fake.active.add("thread-b");
    fake.messages = [
      makeMessage("m-pin-a", {
        threadId: "thread-a",
        authorId: "mod-a",
        authorName: "管理员 A",
        content: "A 的置顶",
        pinned: true,
      }),
      makeMessage("m-pin-b", {
        threadId: "thread-b",
        authorId: "mod-b",
        authorName: "管理员 B",
        content: "B 的置顶",
        pinned: true,
      }),
    ];

    await indexer.runBackfill();

    const posts = await db
      .select()
      .from(documents)
      .where(eq(documents.kind, "forum_post"))
      .orderBy(asc(documents.externalId));
    expect(posts.map((post) => [post.externalId, post.threadId, post.channelId, post.title])).toEqual(
      [
        ["m-pin-a", "thread-a", "f1", "帖子 A"],
        ["m-pin-b", "thread-b", "f1", "帖子 B"],
      ],
    );
  });
});
