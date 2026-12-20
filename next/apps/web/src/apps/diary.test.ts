import { describe, expect, test } from "bun:test";
import {
  createReplyStatsRepo,
  createTestDb,
  documents,
  interactionLogs,
  loans,
  transactions,
} from "@bg/db";
import { buildDiary, collectDiaryStats, type Diary } from "./diary.ts";

const identity = { botName: "类脑娘", currencyName: "类脑币" };

function stat(diary: Diary, label: string) {
  return diary.entries.find((entry) => entry.data_label === label);
}

describe("日记统计", () => {
  test("新库的流水、借款、互动、名片、帖子、回复都注入到对应页面", async () => {
    const db = await createTestDb();
    const now = new Date("2026-12-08T04:00:00Z");
    await db.insert(transactions).values([
      { userId: "u1", amount: 500, reason: "打工奖励" },
      { userId: "u1", amount: -200, reason: "21点游戏下注" },
      { userId: "u1", amount: 100, reason: "21点游戏平局" },
      { userId: "u2", amount: -30, reason: "购买 1x 棒棒糖" },
    ]);
    await db.insert(loans).values([
      { userId: "u1", amount: 300, status: "active" },
      { userId: "u2", amount: 100, status: "paid" },
    ]);
    await db.insert(interactionLogs).values([
      { userId: "u1", type: "feeding" },
      { userId: "u1", type: "feeding" },
      { userId: "u2", type: "confession" },
    ]);
    await db.insert(documents).values([
      { kind: "member", externalId: "m1", content: "名片", createdAt: new Date("2025-10-01T02:00:00Z") },
      {
        kind: "forum_thread",
        externalId: "t1",
        content: "帖子",
        metadata: { createdAt: "2025-09-20T16:30:00.000Z" },
      },
    ]);
    const replies = createReplyStatsRepo(db);
    await replies.record(now);
    await replies.record(now);

    const diary = buildDiary(await collectDiaryStats(db), identity, now);

    expect(stat(diary, "投喂与忏悔")).toMatchObject({ data_value: "被投喂 2 次", data_secondary: "听忏悔 1 次" });
    expect(stat(diary, "打工与卖屁股")).toMatchObject({ data_value: "打工 1 次" });
    expect(stat(diary, "21点")).toMatchObject({ data_value: "你们输给了我 100 枚类脑币" });
    expect(stat(diary, "借款")).toMatchObject({
      data_value: "还有 1 笔没还（300 枚类脑币）",
      data_secondary: "已还清 1 笔",
    });
    expect(stat(diary, "类脑币")).toMatchObject({ data_value: "发出 600 · 花掉 230", data_secondary: "还剩 370 枚" });
    expect(stat(diary, "名片")).toMatchObject({ data_secondary: "第一张是 2025年10月01日 收到的" });
    // 北京时间已是 9 月 21 日
    expect(stat(diary, "论坛")).toMatchObject({ data_value: "论坛里有 1 篇帖子", data_secondary: "最早的一篇在 2025年09月21日" });
    expect(stat(diary, "回复")).toMatchObject({ data_value: "我回复了你们 2 次" });
    expect(diary.days_alive).toBe(450);
  });

  test("空库不报错，日期显示无记录", async () => {
    const db = await createTestDb();
    const diary = buildDiary(await collectDiaryStats(db), identity, new Date("2026-12-08T04:00:00Z"));
    expect(stat(diary, "名片")).toMatchObject({ data_secondary: "第一张是 无记录 收到的" });
    expect(stat(diary, "21点")).toMatchObject({ data_value: "你们赢走了 0 枚类脑币" });
  });
});
