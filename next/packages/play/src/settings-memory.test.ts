import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { UserError } from "@bg/core";
import type { Db } from "@bg/db";
import {
  affection,
  closeTestDb,
  commandSettings,
  configOverrides,
  conversationBlocks,
  createTestDb,
  documents,
  memoryNotes,
  memberTurns,
  mutedChannels,
  toolSettings,
} from "@bg/db";
import { makePlay, NOW } from "./test-helpers.ts";

let db: Db;

beforeEach(async () => {
  db = await createTestDb();
});

afterEach(async () => {
  await closeTestDb(db);
});

describe("affection", () => {
  test("跨日读取时今日获得量归零，每日上限可被覆盖", async () => {
    await db.insert(affection).values({
      userId: "u1",
      points: 12,
      dailyGain: 7,
      lastUpdateDate: "2025-12-31",
    });
    await db.insert(configOverrides).values({
      key: "affection.config",
      value: { DAILY_CHAT_AFFECTION_CAP: 30 },
    });
    const play = makePlay(db);

    const view = await play.affection("u1", NOW);
    expect(view).toEqual({
      points: 12,
      levelName: "陌生",
      dailyGain: 0,
      dailyCap: 30,
    });
  });
});

describe("commandAllowed", () => {
  const base = { channelId: "c1", userId: "u1", now: NOW };

  test("禁言频道拒绝，过期禁言放行", async () => {
    const play = makePlay(db);
    await db.insert(mutedChannels).values({
      channelId: "c1",
      mutedUntil: new Date(NOW.getTime() + 3600_000),
    });
    await expect(play.commandAllowed("投喂", base)).rejects.toThrow(UserError);

    await db.delete(mutedChannels).where(eq(mutedChannels.channelId, "c1"));
    await db.insert(mutedChannels).values({
      channelId: "c1",
      mutedUntil: new Date(NOW.getTime() - 3600_000),
    });
    await expect(play.commandAllowed("投喂", base)).resolves.toBeUndefined();
  });

  test("禁用频道来自覆盖值；未配置时用旧默认列表", async () => {
    const play = makePlay(db);
    await expect(
      play.commandAllowed("忏悔", { ...base, channelId: "1393179379126767686" }),
    ).rejects.toThrow(UserError);

    await db.insert(configOverrides).values({
      key: "channels.disabled_interaction_ids",
      value: ["c1"],
    });
    await expect(play.commandAllowed("忏悔", base)).rejects.toThrow(UserError);
    await expect(
      play.commandAllowed("忏悔", { ...base, channelId: "1393179379126767686" }),
    ).resolves.toBeUndefined();
    await expect(
      play.commandAllowed("忏悔", { ...base, channelId: "c2" }),
    ).resolves.toBeUndefined();
  });

  test("帖主关闭命令后其他人被拒，帖主自己与未设置用户放行", async () => {
    await db
      .insert(commandSettings)
      .values({ userId: "owner", enabledCommands: ["好感度"] });
    const play = makePlay(db);

    await expect(
      play.commandAllowed("投喂", {
        ...base,
        threadOwnerId: "owner",
        userId: "u1",
      }),
    ).rejects.toThrow(UserError);

    await expect(
      play.commandAllowed("好感度", {
        ...base,
        threadOwnerId: "owner",
        userId: "u1",
      }),
    ).resolves.toBeUndefined();

    await expect(
      play.commandAllowed("投喂", {
        ...base,
        threadOwnerId: "owner",
        userId: "owner",
      }),
    ).resolves.toBeUndefined();

    await expect(
      play.commandAllowed("投喂", {
        ...base,
        threadOwnerId: "stranger",
        userId: "u1",
      }),
    ).resolves.toBeUndefined();
  });
});

describe("工具、命令与人设设置", () => {
  test("工具未设置返回 null，保存空列表表示全部关闭", async () => {
    const play = makePlay(db);
    expect(await play.tools.get("u1")).toBeNull();

    await play.tools.set("u1", ["search", "search", "tarot"]);
    expect(await play.tools.get("u1")).toEqual(["search", "tarot"]);

    await play.tools.set("u1", []);
    expect(await play.tools.get("u1")).toEqual([]);
    expect(await play.tools.get("u2")).toBeNull();

    const rows = await db.select().from(toolSettings);
    expect(rows).toHaveLength(1);
  });

  test("命令设置与工具同样区分未设置与空列表", async () => {
    const play = makePlay(db);
    expect(await play.commands.get("u1")).toBeNull();

    await play.commands.set("u1", ["blackjack"]);
    expect(await play.commands.get("u1")).toEqual(["blackjack"]);

    await play.commands.set("u1", []);
    expect(await play.commands.get("u1")).toEqual([]);
  });

  test("人设默认 default，可切换为 gentle/frank", async () => {
    const play = makePlay(db);
    expect(await play.persona.get("u1")).toBe("default");

    await play.persona.set("u1", "gentle");
    expect(await play.persona.get("u1")).toBe("gentle");
    await play.persona.set("u1", "frank");
    expect(await play.persona.get("u1")).toBe("frank");
    expect(await play.persona.get("u2")).toBe("default");
  });
});

describe("profile", () => {
  test("名片取 member 文档的 profile 字段；没有档案返回 undefined", async () => {
    await db.insert(documents).values([
      {
        kind: "member",
        externalId: "member-1",
        authorId: "u1",
        title: "档案标题",
        content: "全文",
        metadata: {
          profile: {
            name: "小明",
            personality: "活泼",
            background: "学生",
            preferences: "拉面",
          },
        },
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      },
      {
        kind: "member",
        externalId: "member-2",
        authorId: "u2",
        title: "另一个",
        content: "全文",
        metadata: {},
      },
    ]);
    const play = makePlay(db);

    const card = await play.profile.get("u1");
    expect(card).toEqual({
      name: "小明",
      personality: "活泼",
      background: "学生",
      preferences: "拉面",
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    });
    expect(await play.profile.get("u3")).toBeUndefined();
    expect((await play.profile.get("u2"))?.name).toBe("另一个");
  });
});

async function seedBlock(
  userId: string,
  id: number,
  text: string,
  start: Date,
): Promise<void> {
  await db.insert(conversationBlocks).values({
    id,
    discordId: userId,
    conversationText: text,
    startTime: start,
    endTime: new Date(start.getTime() + 60_000),
    messageCount: 2,
  });
}

describe("memory", () => {
  test("列表与详情只读写自己的对话块", async () => {
    await seedBlock("u1", 1, "我的第一段对话", new Date("2026-01-01T01:00:00Z"));
    await seedBlock("u1", 2, "我的第二段对话", new Date("2026-01-01T02:00:00Z"));
    await seedBlock("u2", 3, "别人的对话", new Date("2026-01-01T03:00:00Z"));
    const play = makePlay(db);

    const page = await play.memory.blocks("u1", 1, 1);
    expect(page.total).toBe(2);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.preview).toBe("我的第二段对话");

    expect(await play.memory.block("u1", 3)).toBeUndefined();
    expect((await play.memory.block("u1", 1))?.text).toBe("我的第一段对话");

    await play.memory.deleteBlock("u1", 3);
    expect(await play.memory.block("u2", 3)).toBeDefined();
  });

  test("批量删除最近 N 个、全部块与 clearAll 不影响别人", async () => {
    await seedBlock("u1", 1, "第一段", new Date("2026-01-01T01:00:00Z"));
    await seedBlock("u1", 2, "第二段", new Date("2026-01-01T02:00:00Z"));
    await seedBlock("u1", 3, "第三段", new Date("2026-01-01T03:00:00Z"));
    await seedBlock("u2", 4, "别人的", new Date("2026-01-01T04:00:00Z"));
    await db.insert(memberTurns).values([
      { userId: "u1", role: "user", text: "未成块", createdAt: NOW },
      { userId: "u2", role: "user", text: "别人的", createdAt: NOW },
    ]);
    await db.insert(memoryNotes).values([
      { userId: "u1", category: "preference", content: "喜欢拉面" },
      { userId: "u2", category: "preference", content: "喜欢面包" },
    ]);
    const play = makePlay(db);

    expect(await play.memory.deleteRecent("u1", 2)).toBe(2);
    expect((await play.memory.blocks("u1", 1, 10)).total).toBe(1);

    expect(await play.memory.deleteAllBlocks("u1")).toBe(1);
    expect((await play.memory.blocks("u1", 1, 10)).total).toBe(0);
    expect((await play.memory.blocks("u2", 1, 10)).total).toBe(1);

    await play.memory.clearAll("u1");
    expect(await play.memory.notes("u1")).toEqual([]);
    const u1Turns = await db.select().from(memberTurns);
    expect(u1Turns.map((turn) => turn.userId)).toEqual(["u2"]);
    expect(await play.memory.notes("u2")).toHaveLength(1);
  });

  test("记忆笔记只能删除自己的", async () => {
    await db.insert(memoryNotes).values([
      { id: 1, userId: "u1", category: "emotion", content: "开心" },
      { id: 2, userId: "u2", category: "emotion", content: "难过" },
    ]);
    const play = makePlay(db);

    const notes = await play.memory.notes("u1");
    expect(notes).toEqual([{ id: 1, category: "emotion", content: "开心" }]);

    await play.memory.deleteNote("u1", 2);
    expect(await play.memory.notes("u2")).toHaveLength(1);

    await play.memory.deleteNote("u1", 1);
    expect(await play.memory.notes("u1")).toEqual([]);

    expect(await play.memory.deleteAllNotes("u2")).toBe(1);
  });
});
