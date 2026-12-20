import { afterEach, describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import {
  affection,
  blacklists,
  closeTestDb,
  createTestDb,
  dailyWarningStats,
  warnings,
  type Db,
} from "@bg/db";
import {
  createIssueUserWarningTool,
  ISSUE_USER_WARNING_TOOL_NAME,
} from "./issue-user-warning.ts";
import { createFakeDiscord, makeInput } from "./test-helpers.ts";

let db: Db;

afterEach(async () => {
  if (db) await closeTestDb(db);
});

describe("issue_user_warning", () => {
  it("达到阈值时写临时封禁并把警告计数清零", async () => {
    db = await createTestDb();
    const discord = createFakeDiscord();
    const input = makeInput({
      author: { id: "user-1", displayName: "小明" },
      now: new Date("2026-01-02T03:04:00.000Z"),
    });
    const tool = createIssueUserWarningTool({
      db,
      discord,
      // [0,1) → 最短封禁 15 分钟
      random: () => 0,
    })(input);

    expect(tool.name).toBe(ISSUE_USER_WARNING_TOOL_NAME);
    const result = await tool.execute("call-1", {
      reason: "人身攻击：你是个笨蛋",
    });

    const [warning] = await db
      .select({ count: warnings.count })
      .from(warnings)
      .where(
        and(eq(warnings.userId, "user-1"), eq(warnings.guildId, "guild-1")),
      );
    expect(warning?.count).toBe(0);

    const [ban] = await db
      .select({ expiresAt: blacklists.expiresAt })
      .from(blacklists)
      .where(
        and(eq(blacklists.userId, "user-1"), eq(blacklists.guildId, "guild-1")),
      );
    expect(ban?.expiresAt.toISOString()).toBe("2026-01-02T03:19:00.000Z");

    const [stat] = await db
      .select({ count: dailyWarningStats.issueUserWarningCount })
      .from(dailyWarningStats)
      .where(eq(dailyWarningStats.statDate, "2026-01-02"));
    expect(stat?.count).toBe(1);

    const [affectionRow] = await db
      .select({ points: affection.points })
      .from(affection)
      .where(eq(affection.userId, "user-1"));
    expect(affectionRow?.points).toBe(-10);

    expect(discord.sentDms).toHaveLength(1);
    expect(discord.sentDms[0]?.userId).toBe("user-1");
    expect(result.details).toMatchObject({
      status: "blacklisted",
      user_id: "user-1",
      duration_minutes: 15,
      current_warnings: 0,
    });
  });

  it("只能警告当前对话用户，模型无法指定别人", async () => {
    db = await createTestDb();
    const discord = createFakeDiscord();
    const tool = createIssueUserWarningTool({
      db,
      discord,
      random: () => 0,
    })(
      makeInput({
        author: { id: "speaker", displayName: "发言者" },
      }),
    );

    // 模型即使多塞一个 user_id，也不会被读取；schema 里也根本没有这个参数。
    expect(Object.keys(tool.parameters.properties ?? {})).toEqual(["reason"]);
    const params = { reason: "复读骚扰：刷屏", user_id: "victim" };
    await tool.execute("call-2", params);

    const bans = await db
      .select({ userId: blacklists.userId })
      .from(blacklists)
      .where(eq(blacklists.guildId, "guild-1"));
    expect(bans.map((row) => row.userId)).toEqual(["speaker"]);
  });

  it("理由不符合类别时拒绝执行且不写库", async () => {
    db = await createTestDb();
    const discord = createFakeDiscord();
    const tool = createIssueUserWarningTool({ db, discord })(makeInput());

    await expect(
      tool.execute("call-3", { reason: "我不喜欢他" }),
    ).rejects.toThrow("警告理由不符合规范");
    expect(
      await db.select({ id: warnings.id }).from(warnings),
    ).toHaveLength(0);
    expect(await db.select({ id: blacklists.id }).from(blacklists)).toHaveLength(0);
  });
});
