import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  closeTestDb,
  configOverrides,
  conversationBlocks,
  createMemoryWriter,
  createTestDb,
  documents,
  memberTurns,
  type Db,
} from "../index.ts";
import { asc } from "drizzle-orm";

// 真实实现由 agent 注入；这里只需让表情写法可辨认。
const normalizeEmojis = (text: string) => text.replace(/<a?:shy:\d+>/g, "<害羞>");

let db: Db;

beforeEach(async () => {
  db = await createTestDb();
});

afterEach(async () => {
  await closeTestDb(db);
});

const vector = Array.from({ length: 1024 }, () => 0.25);
const embedder = {
  async embed(texts: string[]): Promise<number[][]> {
    return texts.map(() => vector);
  },
};

async function createCard(userId = "u1"): Promise<void> {
  await db.insert(documents).values({
    kind: "member",
    externalId: `member-${userId}`,
    authorId: userId,
    content: "profile",
  });
}

describe("memory writer", () => {
  it("ignores users without a member card", async () => {
    await db.insert(documents).values({
      kind: "general",
      externalId: "entry-1",
      authorId: "u1",
      content: "not a card",
    });
    const writer = createMemoryWriter({ db, embedder, botName: "类脑娘", normalizeEmojis });
    const base = new Date("2026-12-07T02:00:00Z");
    for (let i = 0; i < 5; i += 1) {
      await writer.record(
        "u1",
        `q${i + 1}`,
        `a${i + 1}`,
        new Date(base.getTime() + i * 60_000),
      );
    }

    expect(await db.select().from(memberTurns)).toHaveLength(0);
    expect(await db.select().from(conversationBlocks)).toHaveLength(0);
  });

  it("turns the first 10 turns into one block and clears them", async () => {
    await createCard();
    const writer = createMemoryWriter({ db, embedder, botName: "类脑娘", normalizeEmojis });
    const base = new Date("2026-12-07T02:00:00Z");
    for (let i = 0; i < 5; i += 1) {
      await writer.record(
        "u1",
        i === 0 ? "你好 <:shy:1425170441739436032>" : `问题${i + 1}`,
        `回答${i + 1}`,
        new Date(base.getTime() + i * 60_000),
      );
    }

    expect(await db.select().from(memberTurns)).toHaveLength(0);
    const [block] = await db.select().from(conversationBlocks);
    expect(block!.discordId).toBe("u1");
    expect(block!.messageCount).toBe(10);
    expect(block!.conversationText).toBe(
      [
        "用户: 你好 <害羞>",
        "类脑娘: 回答1",
        "用户: 问题2",
        "类脑娘: 回答2",
        "用户: 问题3",
        "类脑娘: 回答3",
        "用户: 问题4",
        "类脑娘: 回答4",
        "用户: 问题5",
        "类脑娘: 回答5",
      ].join("\n"),
    );
    expect(block!.startTime.toISOString()).toBe(base.toISOString());
    expect(block!.endTime.toISOString()).toBe(
      new Date(base.getTime() + 4 * 60_000).toISOString(),
    );
    expect(JSON.parse(block!.embedding!)).toHaveLength(1024);
  });

  it("slices one block when two replies race", async () => {
    await createCard();
    const writer = createMemoryWriter({ db, embedder, botName: "类脑娘", normalizeEmojis });
    const base = new Date("2026-12-07T02:00:00Z");
    await db.insert(memberTurns).values(
      Array.from({ length: 8 }, (_, index) => ({
        userId: "u1",
        role: index % 2 === 0 ? "user" : "assistant",
        text: `old${index + 1}`,
        createdAt: new Date(base.getTime() + index * 1000),
      })),
    );

    await Promise.all([
      writer.record("u1", "ua", "ra", new Date(base.getTime() + 10_000)),
      writer.record("u1", "ub", "rb", new Date(base.getTime() + 11_000)),
    ]);

    expect(await db.select().from(conversationBlocks)).toHaveLength(1);
    expect(await db.select().from(memberTurns)).toHaveLength(2);
  });

  it("keeps only max_blocks_per_user newest blocks", async () => {
    await createCard();
    await db.insert(configOverrides).values({
      key: "rag.conversation_memory.config",
      value: { block_size: 2, max_blocks_per_user: 2 },
    });
    const writer = createMemoryWriter({ db, embedder, botName: "类脑娘", normalizeEmojis });
    const base = new Date("2026-12-07T02:00:00Z");
    for (let i = 0; i < 4; i += 1) {
      await writer.record(
        "u1",
        `q${i + 1}`,
        `a${i + 1}`,
        new Date(base.getTime() + i * 60_000),
      );
    }

    const blocks = await db
      .select({ text: conversationBlocks.conversationText })
      .from(conversationBlocks)
      .orderBy(asc(conversationBlocks.startTime));
    expect(blocks.map((block) => block.text)).toEqual([
      "用户: q3\n类脑娘: a3",
      "用户: q4\n类脑娘: a4",
    ]);
  });

  it("does nothing when the override disables memory", async () => {
    await createCard();
    await db.insert(configOverrides).values({
      key: "rag.conversation_memory.config",
      value: { enabled: false },
    });
    const writer = createMemoryWriter({ db, embedder, botName: "类脑娘", normalizeEmojis });
    const base = new Date("2026-12-07T02:00:00Z");
    for (let i = 0; i < 5; i += 1) {
      await writer.record(
        "u1",
        `q${i + 1}`,
        `a${i + 1}`,
        new Date(base.getTime() + i * 60_000),
      );
    }

    expect(await db.select().from(memberTurns)).toHaveLength(0);
    expect(await db.select().from(conversationBlocks)).toHaveLength(0);
  });
});
