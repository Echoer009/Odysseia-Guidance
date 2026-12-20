import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  affection,
  blacklists,
  closeTestDb,
  configOverrides,
  contentFilterKeywords,
  createChatGateRepo,
  createContentFilterRepo,
  createTestDb,
  createWarmupRepo,
  guildSettings,
  mutedChannels,
  warmupChannels,
  warnings,
  type Db,
} from "../index.ts";

let db: Db;

beforeEach(async () => {
  db = await createTestDb();
});

afterEach(async () => {
  await closeTestDb(db);
});

describe("warmup repo", () => {
  it("defaults the guild switch to on and only treats listed channels as warmup channels", async () => {
    const repo = createWarmupRepo(db);
    expect(await repo.isWarmupEnabled("g1")).toBe(true);

    await db.insert(guildSettings).values({
      guildId: "g1",
      chatEnabled: true,
      warmupEnabled: false,
    });
    await db.insert(warmupChannels).values({ guildId: "g1", channelId: "forum-1" });

    expect(await repo.isWarmupEnabled("g1")).toBe(false);
    expect(await repo.isWarmupChannel("g1", "forum-1")).toBe(true);
    expect(await repo.isWarmupChannel("g1", "forum-2")).toBe(false);
    expect(await repo.isWarmupChannel("g2", "forum-1")).toBe(false);
  });

  it("keeps null as 'never chose' and persists the consent choice", async () => {
    const repo = createWarmupRepo(db);
    expect(await repo.getThreadSettings("owner-1")).toEqual({
      warmupEnabled: null,
      blocksThreadReplies: false,
    });

    await repo.setWarmupEnabled("owner-1", false);
    expect(await repo.getThreadSettings("owner-1")).toEqual({
      warmupEnabled: false,
      blocksThreadReplies: false,
    });

    await repo.setWarmupEnabled("owner-1", true);
    expect((await repo.getThreadSettings("owner-1")).warmupEnabled).toBe(true);
  });

  it("returns the configured message override", async () => {
    await db.insert(configOverrides).values({
      key: "feature.warmup_messages",
      value: { consent_dm: "自定义私信" },
    });
    expect(await createWarmupRepo(db).getMessagesOverride()).toEqual({
      consent_dm: "自定义私信",
    });
  });
});

describe("content filter repo", () => {
  it("only exposes keywords that are not ignored", async () => {
    await db.insert(contentFilterKeywords).values([
      { keyword: "做爱", ignored: false },
      { keyword: "忽略我", ignored: true },
    ]);
    expect(await createContentFilterRepo(db).getActiveKeywords()).toEqual(["做爱"]);
  });

  it("invalidates the 60s cache when a keyword is added, ignored or unignored", async () => {
    let now = 0;
    const repo = createContentFilterRepo(db, { now: () => now });
    expect(await repo.getActiveKeywords()).toEqual([]);

    await db.insert(contentFilterKeywords).values({ keyword: "direct" });
    now += 1_000;
    expect(await repo.getActiveKeywords()).toEqual([]);

    now += 60_000;
    expect((await repo.getActiveKeywords()).sort()).toEqual(["direct"]);

    expect(await repo.addKeyword("  Sensitive ")).toBe(true);
    expect(await repo.getActiveKeywords()).toEqual(["direct", "Sensitive".toLowerCase()]);

    await repo.ignoreKeywords(["sensitive"]);
    expect(await repo.getActiveKeywords()).toEqual(["direct"]);

    await repo.unignoreKeyword("sensitive");
    expect((await repo.getActiveKeywords()).sort()).toEqual(["direct", "sensitive"]);
  });

  it("warning writes a blacklist, deducts affection and resets the warning count", async () => {
    const repo = createContentFilterRepo(db);
    const now = new Date("2026-12-07T00:00:00Z");
    const expiresAt = new Date("2026-12-07T00:30:00Z");

    await repo.recordWarning("user-1", "guild-1", expiresAt, now);

    const [warning] = await db
      .select({ count: warnings.count })
      .from(warnings);
    expect(warning?.count).toBe(0);
    const [blacklist] = await db
      .select({ expiresAt: blacklists.expiresAt })
      .from(blacklists);
    expect(blacklist?.expiresAt).toEqual(expiresAt);
    const [row] = await db.select({ points: affection.points }).from(affection);
    expect(row?.points).toBe(-10);
  });

  it("removes keywords and reports whether anything changed", async () => {
    const repo = createContentFilterRepo(db);
    expect(await repo.removeKeyword("missing")).toBe(false);
    await db.insert(contentFilterKeywords).values({ keyword: "word" });
    expect(await repo.getActiveKeywords()).toEqual(["word"]);
    expect(await repo.removeKeyword("word")).toBe(true);
    expect(await repo.getActiveKeywords()).toEqual([]);
  });
});

describe("channel mute repo", () => {
  it("expires the mute after muted_until and deletes the stale row", async () => {
    const repo = createChatGateRepo(db);
    const start = new Date("2026-12-07T00:00:00Z");
    await repo.muteChannel("channel-1", 30, start);

    expect(await repo.isChannelMuted("channel-1", new Date("2026-12-07T00:29:59Z"))).toBe(true);
    expect(await repo.isChannelMuted("channel-1", new Date("2026-12-07T00:30:00Z"))).toBe(false);
    expect(await db.select({ id: mutedChannels.channelId }).from(mutedChannels)).toEqual([]);
  });
});
