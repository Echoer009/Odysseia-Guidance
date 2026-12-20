import { afterEach, describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { UserError, type ReplyInput } from "@bg/core";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { obj } from "@earendil-works/pi-schema";
import {
  auditLog,
  blacklists,
  chunks,
  closeTestDb,
  createChatGateRepo,
  createTestDb,
  createUserContextRepo,
  createWarmupRepo,
  documents,
  toolSettings,
  workEvents,
  type Db,
} from "@bg/db";
import { createToolFactory, type ToolFactoryDeps } from "@bg/tools";
import { createAdmin } from "./admin.ts";
import { testEmbedder } from "./test-helpers.ts";

let db: Db;

afterEach(async () => {
  await closeTestDb(db);
});

const now = new Date("2026-05-01T12:00:00Z");

function builder(name: string): (input: ReplyInput) => AgentTool {
  return () => ({
    name,
    label: name,
    description: name,
    parameters: obj({}),
    execute: async () => ({ content: [], details: {} }),
  });
}

function replyInput(ownerId?: string): ReplyInput {
  return {
    guildName: "测试服",
    channel: { id: "c1", name: "频道", kind: "text", nsfw: false },
    thread: ownerId
      ? { id: "t1", title: "帖子", tags: [], ownerId, ownerName: "帖主" }
      : undefined,
    author: { id: "visitor", displayName: "访客" },
    content: "",
    images: [],
    history: [],
    botUserId: "bot",
    now,
  };
}

describe("createAdmin.members", () => {
  it("创建后能搜索/读取，修改会重建向量", async () => {
    db = await createTestDb();
    const admin = createAdmin({ db, embedder: testEmbedder });
    const id = await admin.members.create(
      {
        name: "小明",
        discordId: "12345678901234567",
        personality: "活泼",
        background: "住在海边",
        preferences: "喜欢猫",
      },
      now,
    );

    const byName = await admin.members.search("小明", 1);
    expect(byName.total).toBe(1);
    expect(byName.items[0]?.id).toBe(id);
    const byId = await admin.members.search("12345678901234567", 1);
    expect(byId.items[0]?.name).toBe("小明");

    const before = await db
      .select({ text: chunks.text })
      .from(chunks)
      .where(eq(chunks.documentId, id));
    expect(before.some((chunk) => chunk.text.includes("活泼"))).toBe(true);

    await admin.members.update(
      id,
      { personality: "冷静", preferences: "喜欢狗" },
      new Date(now.getTime() + 1000),
    );

    const record = await admin.members.get(id);
    expect(record?.personality).toBe("冷静");
    expect(record?.preferences).toBe("喜欢狗");

    const after = await db
      .select({ text: chunks.text })
      .from(chunks)
      .where(eq(chunks.documentId, id));
    expect(after.some((chunk) => chunk.text.includes("冷静"))).toBe(true);
    expect(after.some((chunk) => chunk.text.includes("活泼"))).toBe(false);

    const context = await createUserContextRepo(db).load("12345678901234567");
    expect(context.profile?.personality).toBe("冷静");
  });

  it("同一 Discord ID 再次创建会更新原档案", async () => {
    db = await createTestDb();
    const admin = createAdmin({ db, embedder: testEmbedder });
    const first = await admin.members.create(
      { name: "小明", discordId: "123", personality: "活泼" },
      now,
    );
    const second = await admin.members.create(
      { name: "小明改", discordId: "123", personality: "温和" },
      now,
    );
    expect(second).toBe(first);
    expect(await db.select().from(documents)).toHaveLength(1);
    const record = await admin.members.get(first);
    expect(record?.name).toBe("小明改");
  });
});

describe("createAdmin.knowledge", () => {
  it("增改删都会同步文档与向量", async () => {
    db = await createTestDb();
    const admin = createAdmin({ db, embedder: testEmbedder });
    const id = await admin.knowledge.create(
      { title: "猫咖", category: "社区信息", content: "猫很亲人" },
      now,
    );

    const found = await admin.knowledge.search("猫咖", 1);
    expect(found.total).toBe(1);
    expect(found.items[0]?.content).toBe("猫很亲人");

    await admin.knowledge.update(
      id,
      { content: "现在关门了" },
      new Date(now.getTime() + 1000),
    );
    const record = await admin.knowledge.get(id);
    expect(record?.content).toBe("现在关门了");
    const stored = await db
      .select({ text: chunks.text })
      .from(chunks)
      .where(eq(chunks.documentId, id));
    expect(stored.some((chunk) => chunk.text.includes("关门"))).toBe(true);
    expect(stored.some((chunk) => chunk.text.includes("亲人"))).toBe(false);

    await admin.knowledge.remove(id);
    expect(await db.select().from(documents)).toHaveLength(0);
    expect(await db.select().from(chunks)).toHaveLength(0);
  });
});

describe("createAdmin.workEvents", () => {
  it("列表、详情与修改", async () => {
    db = await createTestDb();
    const admin = createAdmin({ db, embedder: testEmbedder });
    await db.insert(workEvents).values({
      eventType: "sell_body",
      name: "午夜牛郎",
      description: "服务描述",
      rewardRangeMin: 200,
      rewardRangeMax: 300,
      createdBy: "u1",
      createdAt: now,
    });

    const list = await admin.workEvents.list(1);
    expect(list.total).toBe(1);
    const id = list.items[0]!.id;

    await admin.workEvents.update(id, {
      name: "白天牛郎",
      rewardRangeMax: 400,
      goodEventModifier: 1.5,
    });
    const event = await admin.workEvents.get(id);
    expect(event?.name).toBe("白天牛郎");
    expect(event?.rewardRangeMax).toBe(400);
    expect(event?.goodEventModifier).toBe(1.5);
  });
});

describe("createAdmin.blacklist", () => {
  it("重复封禁报错且不产生副作用，解封不存在返回 false", async () => {
    db = await createTestDb();
    const admin = createAdmin({ db, embedder: testEmbedder });

    await admin.blacklist.ban({
      userId: "u1",
      guildId: "g1",
      minutes: 60,
      reason: "测试",
      now,
    });
    await expect(
      admin.blacklist.ban({
        userId: "u1",
        guildId: "g1",
        minutes: 60,
        reason: "重复",
        now,
      }),
    ).rejects.toBeInstanceOf(UserError);

    expect(await db.select().from(blacklists)).toHaveLength(1);
    expect(await db.select().from(auditLog)).toHaveLength(1);

    expect(await admin.blacklist.unban("u1", "g1")).toBe(true);
    expect(await admin.blacklist.unban("u1", "g1")).toBe(false);
  });

  it("全局与服务器黑名单互不影响", async () => {
    db = await createTestDb();
    const admin = createAdmin({ db, embedder: testEmbedder });
    await admin.blacklist.ban({
      userId: "u1",
      guildId: null,
      minutes: 60,
      reason: "全局",
      now,
    });
    await admin.blacklist.ban({
      userId: "u1",
      guildId: "g1",
      minutes: 60,
      reason: "服务器",
      now,
    });
    expect(await db.select().from(blacklists)).toHaveLength(2);
  });
});

describe("createAdmin 设置", () => {
  it("冷却设置可被 chat-gate 读到", async () => {
    db = await createTestDb();
    const admin = createAdmin({ db, embedder: testEmbedder });
    await admin.cooldown.set(
      "g1",
      "c1",
      "channel",
      {
        chatEnabled: false,
        cooldownSeconds: 60,
        cooldownDuration: null,
        cooldownLimit: null,
      },
      now,
    );

    const stored = await admin.cooldown.get("g1", "c1");
    expect(stored).toMatchObject({
      entityType: "channel",
      chatEnabled: false,
      cooldownSeconds: 60,
    });

    const gate = createChatGateRepo(db);
    const config = await gate.getEffectiveChannelConfig("g1", {
      id: "c1",
      name: "频道",
      kind: "text",
      nsfw: false,
    });
    expect(config.chatEnabled).toBe(false);
    expect(config.cooldown.seconds).toBe(60);
  });

  it("暖贴频道与开关可被 warmup 仓储读到", async () => {
    db = await createTestDb();
    const admin = createAdmin({ db, embedder: testEmbedder });
    const warmup = createWarmupRepo(db);
    expect(await admin.warmup.enabled("g1")).toBe(true);

    await admin.warmup.setChannels("g1", ["b", "a", "a"]);
    expect(await admin.warmup.channels("g1")).toEqual(["a", "b"]);
    expect(await warmup.isWarmupChannel("g1", "a")).toBe(true);

    await admin.warmup.setEnabled("g1", false);
    expect(await admin.warmup.enabled("g1")).toBe(false);
    expect(await warmup.isWarmupEnabled("g1")).toBe(false);
  });

  it("聊天/投喂/延迟开关可被 chat-gate 读到", async () => {
    db = await createTestDb();
    const admin = createAdmin({ db, embedder: testEmbedder });
    await admin.switches.set("chat", false);
    await admin.switches.set("feeding", false);
    await admin.switches.set("replyDelay", 45);

    expect(await admin.switches.get()).toEqual({
      chat: false,
      feeding: false,
      replyDelay: 45,
    });
    const gate = createChatGateRepo(db);
    expect(await gate.isChatGloballyEnabled("g1")).toBe(false);
  });

  it("工具禁用/保留设置与现有工具注册表一致", async () => {
    db = await createTestDb();
    const admin = createAdmin({ db, embedder: testEmbedder });
    const deps: ToolFactoryDeps = {
      db,
      builders: {
        search: builder("search"),
        tarot_reading: builder("tarot_reading"),
        issue_user_warning: builder("issue_user_warning"),
      },
      disabledByEnv: [],
    };
    const names = async (input: ReplyInput) =>
      (await createToolFactory(deps)(input)).map((tool) => tool.name).sort();

    await admin.tools.setDisabled(["search"]);
    expect(await admin.tools.disabled()).toEqual(["search"]);
    expect(await names(replyInput())).toEqual([
      "issue_user_warning",
      "tarot_reading",
    ]);

    await admin.tools.setDisabled([]);
    await admin.tools.setProtected(["search"]);
    expect(await admin.tools.protected()).toEqual(["search"]);
    await db.insert(toolSettings).values({
      userId: "owner",
      enabledTools: ["tarot_reading"],
    });
    expect(await names(replyInput("owner"))).toEqual([
      "search",
      "tarot_reading",
    ]);
  });

  it("记忆摘要读写复用成员名片", async () => {
    db = await createTestDb();
    const admin = createAdmin({ db, embedder: testEmbedder });
    const id = await admin.members.create(
      { name: "小明", discordId: "123", personality: "活泼" },
      now,
    );
    expect(await admin.memory.summary("123")).toBeUndefined();

    await admin.memory.setSummary("123", "记性很好");
    expect(await admin.memory.summary("123")).toBe("记性很好");
    expect((await admin.members.get(id))?.summary).toBe("记性很好");

    await expect(admin.memory.setSummary("missing", "x")).rejects.toBeInstanceOf(
      UserError,
    );
  });
});
