import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { ChannelRef } from "@bg/core";
import {
  blacklists,
  channelSettings,
  closeTestDb,
  configOverrides,
  createChatGateRepo,
  createCooldownRepo,
  createPromptRepo,
  createScopeInstructionRepo,
  createTestDb,
  createUserContextRepo,
  documents,
  guildSettings,
  memberTurns,
  memoryNotes,
  affection,
  personaPreferences,
  scopeInstructions,
  threadSettings,
  type Db,
} from "../index.ts";

let db: Db;

beforeEach(async () => {
  db = await createTestDb();
});

afterEach(async () => {
  await closeTestDb(db);
});

const textChannel: ChannelRef = {
  id: "200",
  name: "general",
  kind: "text",
  categoryId: "100",
  nsfw: false,
};

const threadChannel: ChannelRef = {
  id: "300",
  name: "a thread",
  kind: "thread",
  parentId: "200",
  categoryId: "100",
  nsfw: false,
};

describe("chat gate", () => {
  it("inherits category then overrides field by field on the channel", async () => {
    await db.insert(channelSettings).values([
      {
        guildId: "1",
        entityId: "100",
        entityType: "category",
        chatEnabled: false,
        cooldownSeconds: 100,
        cooldownDuration: 600,
        cooldownLimit: 5,
      },
      {
        guildId: "1",
        entityId: "200",
        entityType: "channel",
        chatEnabled: null,
        cooldownSeconds: 30,
        cooldownDuration: null,
        cooldownLimit: 2,
      },
    ]);

    const config = await createChatGateRepo(db).getEffectiveChannelConfig(
      "1",
      textChannel,
    );
    expect(config).toEqual({
      chatEnabled: false,
      cooldown: { seconds: 30, durationSeconds: 600, limit: 2 },
    });
  });

  it("uses the parent channel's config for threads", async () => {
    await db.insert(channelSettings).values({
      guildId: "1",
      entityId: "200",
      entityType: "channel",
      chatEnabled: true,
      cooldownSeconds: 12,
    });

    const config = await createChatGateRepo(db).getEffectiveChannelConfig(
      "1",
      threadChannel,
    );
    expect(config.cooldown).toEqual({ seconds: 12 });
  });

  it("defaults to enabled with no cooldown", async () => {
    expect(
      await createChatGateRepo(db).getEffectiveChannelConfig("1", textChannel),
    ).toEqual({ chatEnabled: true, cooldown: {} });
  });

  it("reads the guild switch and falls back to the shared global switch", async () => {
    const repo = createChatGateRepo(db);
    expect(await repo.isChatGloballyEnabled("1")).toBe(true);

    await db.insert(guildSettings).values({
      guildId: "1",
      chatEnabled: false,
      warmupEnabled: true,
    });
    expect(await repo.isChatGloballyEnabled("1")).toBe(false);

    await db.insert(guildSettings).values({
      guildId: "2",
      chatEnabled: true,
      warmupEnabled: true,
    });
    expect(await repo.isChatGloballyEnabled("2")).toBe(true);
  });

  it("exposes the thread owner's personal policy and block flag", async () => {
    await db.insert(threadSettings).values([
      {
        userId: "owner-fixed",
        cooldownSeconds: 45,
        cooldownDuration: 60,
        cooldownLimit: 2,
        blocksThreadReplies: false,
      },
      {
        userId: "owner-freq",
        cooldownDuration: 60,
        cooldownLimit: 3,
        blocksThreadReplies: true,
      },
    ]);
    const repo = createChatGateRepo(db);
    expect(await repo.getThreadOwnerCooldown("owner-fixed")).toEqual({
      seconds: 45,
    });
    expect(await repo.getThreadOwnerCooldown("owner-freq")).toEqual({
      durationSeconds: 60,
      limit: 3,
    });
    expect(await repo.getThreadOwnerCooldown("unknown")).toBeUndefined();
    expect(await repo.ownerBlocksThreadReplies("owner-freq")).toBe(true);
    expect(await repo.ownerBlocksThreadReplies("owner-fixed")).toBe(false);
  });

  it("honours blacklist expiry and scope", async () => {
    const now = new Date("2026-01-01T00:00:00Z");
    await db.insert(blacklists).values([
      { userId: "expired", guildId: null, expiresAt: new Date("2025-12-31T00:00:00Z") },
      { userId: "active-global", guildId: null, expiresAt: new Date("2026-01-02T00:00:00Z") },
      { userId: "active-guild", guildId: "1", expiresAt: new Date("2026-01-02T00:00:00Z") },
    ]);
    const repo = createChatGateRepo(db);
    expect(await repo.isGloballyBlacklisted("expired", now)).toBe(false);
    expect(await repo.isGloballyBlacklisted("active-global", now)).toBe(true);
    expect(await repo.isBlacklisted("active-guild", "1", now)).toBe(true);
    expect(await repo.isBlacklisted("active-guild", "2", now)).toBe(false);
    expect(await repo.isBlacklisted("active-global", "1", now)).toBe(false);
  });
});

describe("cooldown", () => {
  it("enforces a fixed interval", async () => {
    const repo = createCooldownRepo(db);
    const policy = { seconds: 10 };
    expect(await repo.tryAcquire("u", "c", policy, new Date("2026-01-01T00:00:00Z"))).toBe(true);
    expect(await repo.tryAcquire("u", "c", policy, new Date("2026-01-01T00:00:05Z"))).toBe(false);
    expect(await repo.tryAcquire("u", "c", policy, new Date("2026-01-01T00:00:10Z"))).toBe(true);
  });

  it("enforces a sliding window limit", async () => {
    const repo = createCooldownRepo(db);
    const policy = { durationSeconds: 60, limit: 2 };
    expect(await repo.tryAcquire("u", "c", policy, new Date("2026-01-01T00:00:00Z"))).toBe(true);
    expect(await repo.tryAcquire("u", "c", policy, new Date("2026-01-01T00:00:01Z"))).toBe(true);
    expect(await repo.tryAcquire("u", "c", policy, new Date("2026-01-01T00:00:02Z"))).toBe(false);
    expect(await repo.tryAcquire("u", "c", policy, new Date("2026-01-01T00:01:01Z"))).toBe(true);
  });

  it("lets only the allowed number through under concurrent calls", async () => {
    const repo = createCooldownRepo(db);
    const policy = { durationSeconds: 60, limit: 1 };
    const now = new Date("2026-01-01T00:00:00Z");
    const results = await Promise.all(
      Array.from({ length: 4 }, () => repo.tryAcquire("u", "c", policy, now)),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
  });
});

describe("scope instructions", () => {
  it("orders global, guild, channel ids, then thread and skips disabled", async () => {
    await db.insert(scopeInstructions).values([
      { scopeType: "thread", scopeId: "t1", content: "thread" },
      { scopeType: "channel", scopeId: "parent", content: "parent" },
      { scopeType: "channel", scopeId: "category", content: "category" },
      { scopeType: "channel", scopeId: "channel", content: "channel" },
      { scopeType: "guild", scopeId: "g1", content: "guild" },
      { scopeType: "global", scopeId: "*", content: "global" },
      { scopeType: "guild", scopeId: "g2", content: "other guild" },
      { scopeType: "thread", scopeId: "t1", content: "disabled", enabled: false },
    ]);
    const repo = createScopeInstructionRepo(db);
    const list = await repo.listFor({
      guildId: "g1",
      channelIds: ["category", "parent", "channel"],
      threadId: "t1",
    });
    expect(list.map((i) => i.content)).toEqual([
      "global",
      "guild",
      "category",
      "parent",
      "channel",
      "thread",
    ]);
    expect(list[0]).toEqual({ scopeType: "global", scopeId: "*", content: "global" });
  });
});

describe("user context", () => {
  it("returns no profile memory for a user without a community card", async () => {
    await db.insert(affection).values({ userId: "u1", points: 45 });
    await db.insert(memoryNotes).values({
      userId: "u1",
      category: "emotion",
      content: "stale note",
    });
    const context = await createUserContextRepo(db).load("u1");
    expect(context.profile).toBeUndefined();
    expect(context.memoryNotes).toBeUndefined();
    expect(context.recentChat).toEqual([]);
    expect(context.affection).toEqual({ points: 45, level: 8, levelName: "熟悉" });
    expect(context.personaStyle).toBe("default");
  });

  it("loads profile, formatted notes, turns and persona for card holders", async () => {
    await db.insert(documents).values({
      kind: "member",
      externalId: "member-1",
      authorId: "u1",
      title: "小明",
      content: "profile",
      metadata: {
        profile: { name: "小明", discord_id: "u1", personality: "友好" },
      },
    });
    await db.insert(memberTurns).values([
      { userId: "u1", role: "user", text: "hi" },
      { userId: "u1", role: "assistant", text: "hello there" },
    ]);
    await db.insert(memoryNotes).values([
      { userId: "u1", category: "status", content: "考试周" },
      { userId: "u1", category: "emotion", content: "开心" },
    ]);
    await db.insert(personaPreferences).values({ userId: "u1", style: "gentle" });

    const context = await createUserContextRepo(db).load("u1");
    expect(context.profile).toEqual({ name: "小明", discord_id: "u1", personality: "友好" });
    expect(context.memoryNotes).toContain("[情感] (ID:");
    expect(context.memoryNotes!.indexOf("[情感]")).toBeLessThan(
      context.memoryNotes!.indexOf("[状态]"),
    );
    expect(context.recentChat).toEqual([
      { role: "user", text: "hi" },
      { role: "assistant", text: "hello there" },
    ]);
    expect(context.personaStyle).toBe("gentle");
  });

  it("returns the last 10 turns in chronological order", async () => {
    await db.insert(documents).values({
      kind: "member",
      externalId: "member-1",
      authorId: "u1",
      content: "profile",
    });
    await db.insert(memberTurns).values(
      Array.from({ length: 12 }, (_, index) => ({
        userId: "u1",
        role: index % 2 === 0 ? "user" : "assistant",
        text: `m${index + 1}`,
      })),
    );

    const context = await createUserContextRepo(db).load("u1");
    expect(context.recentChat.map((turn) => turn.text)).toEqual([
      "m3",
      "m4",
      "m5",
      "m6",
      "m7",
      "m8",
      "m9",
      "m10",
      "m11",
      "m12",
    ]);
    expect(context.recentChat[0]!.role).toBe("user");
    expect(context.recentChat[1]!.role).toBe("assistant");
  });

  it("filters out member turns older than recentChatCutoffAt", async () => {
    await db.insert(documents).values({
      kind: "member",
      externalId: "member-1",
      authorId: "u1",
      content: "profile",
    });
    const cutoff = new Date("2026-12-20T00:00:00.000Z");
    await db.insert(memberTurns).values([
      { userId: "u1", role: "user", text: "old-u", createdAt: new Date("2026-12-19T23:59:00.000Z") },
      { userId: "u1", role: "assistant", text: "old-a", createdAt: new Date("2026-12-19T23:59:30.000Z") },
      { userId: "u1", role: "user", text: "new-u", createdAt: new Date("2026-12-20T00:00:00.000Z") },
      { userId: "u1", role: "assistant", text: "new-a", createdAt: new Date("2026-12-20T00:01:00.000Z") },
    ]);

    const context = await createUserContextRepo(db, { recentChatCutoffAt: cutoff }).load("u1");
    expect(context.recentChat).toEqual([
      { role: "user", text: "new-u" },
      { role: "assistant", text: "new-a" },
    ]);
  });
});

describe("prompt repo", () => {
  it("prefers model-specific then default override, else builtin", async () => {
    await db.insert(configOverrides).values([
      {
        key: "persona.variant.gentle.default.system_prompt",
        value: "default override",
      },
      {
        key: "persona.variant.gentle.model-x.system_prompt",
        value: "model override",
      },
    ]);
    const repo = createPromptRepo(db, (style, model) => `builtin:${style}:${model}`);
    expect(await repo.getPersonaPrompt("gentle", "model-x")).toBe("model override");
    expect(await repo.getPersonaPrompt("gentle", "other")).toBe("default override");
    expect(await repo.getPersonaPrompt("frank", "model-x")).toBe(
      "builtin:frank:model-x",
    );
    expect(await repo.getPersonaPrompt("default", "model-x")).toBe(
      "builtin:default:model-x",
    );
  });
});
