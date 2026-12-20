import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { UserError } from "@bg/core";
import type { Db } from "@bg/db";
import {
  affection,
  balances,
  closeTestDb,
  createTestDb,
  dailyStats,
  globalSettings,
  interactionLogs,
  transactions,
} from "@bg/db";
import { createPlay } from "./service.ts";
import { fixedEmbedder, IMAGE, makePlay, NOW, scriptedGenerator } from "./test-helpers.ts";
import { DEFAULT_FEEDING_IMAGE } from "./prompts.ts";

let db: Db;

beforeEach(async () => {
  db = await createTestDb();
});

afterEach(async () => {
  await closeTestDb(db);
});

async function insertLog(
  userId: string,
  type: "feeding" | "confession",
  at: Date,
): Promise<void> {
  await db.insert(interactionLogs).values({ userId, type, timestamp: at });
}

describe("feed", () => {
  test("全局开关关闭时拒绝，且不消耗生成", async () => {
    await db.insert(globalSettings).values({
      key: "feeding_command_enabled",
      value: "false",
    });
    const generator = scriptedGenerator(["不应被调用"]);
    const play = makePlay(db, { generator });

    await expect(
      play.feed({
        userId: "u1",
        displayName: "小明",
        image: IMAGE,
        isDeveloper: false,
        now: NOW,
      }),
    ).rejects.toThrow(UserError);
    expect(generator.requests).toHaveLength(0);
  });

  test("冷却中拒绝；开发者绕过冷却", async () => {
    await insertLog("u1", "feeding", new Date(NOW.getTime() - 3600_000));
    const play = makePlay(db);

    await expect(
      play.feed({
        userId: "u1",
        displayName: "小明",
        image: IMAGE,
        isDeveloper: false,
        now: NOW,
      }),
    ).rejects.toThrow(UserError);

    const result = await play.feed({
      userId: "u1",
      displayName: "小明",
      image: IMAGE,
      isDeveloper: true,
      now: NOW,
    });
    expect(result.text).toBe("好");
  });

  test("今日第 4 次投喂被拒；开发者不受每日 3 次限制", async () => {
    for (const hours of [4, 5, 6]) {
      await insertLog(
        "u1",
        "feeding",
        new Date(NOW.getTime() - hours * 3600_000),
      );
    }
    const play = makePlay(db);

    await expect(
      play.feed({
        userId: "u1",
        displayName: "小明",
        image: IMAGE,
        isDeveloper: false,
        now: NOW,
      }),
    ).rejects.toThrow(UserError);

    const result = await play.feed({
      userId: "u1",
      displayName: "小明",
      image: IMAGE,
      isDeveloper: true,
      now: NOW,
    });
    expect(result.coins).toBe(10);
  });

  test("标签缺省值：好感 1、币 10；无标签时正文原样保留", async () => {
    const generator = scriptedGenerator([
      "普通评价<affection:x;coins:y>",
      "只有正文",
    ]);
    const play = makePlay(db, { generator });

    const first = await play.feed({
      userId: "u1",
      displayName: "小明",
      image: IMAGE,
      isDeveloper: false,
      now: NOW,
    });
    expect(first.text).toBe("普通评价");
    expect(first.affection).toBe(1);
    expect(first.coins).toBe(10);

    const second = await play.feed({
      userId: "u2",
      displayName: "小红",
      image: IMAGE,
      isDeveloper: false,
      now: NOW,
    });
    expect(second.text).toBe("只有正文");
    expect(second.affection).toBe(1);
    expect(second.coins).toBe(10);
  });

  test("奖励落库：好感、余额、流水、互动记录与日报计数同一事务", async () => {
    const generator = scriptedGenerator([
      "太香了<微笑><is_food:是;food_desc:蛋糕;scene_desc:无;affection:+5;coins:+120>",
    ]);
    const play = makePlay(db, {
      generator,
      responseImage: async (kind) => `https://festival/${kind}.png`,
    });

    const result = await play.feed({
      userId: "u1",
      displayName: "小明",
      image: IMAGE,
      isDeveloper: false,
      now: NOW,
    });

    expect(result).toEqual({
      text: "太香了<微笑>",
      affection: 5,
      coins: 120,
      imageUrl: "https://festival/feeding.png",
    });

    const [affectionRow] = await db.select().from(affection);
    expect(affectionRow?.points).toBe(5);

    const [balanceRow] = await db.select().from(balances);
    expect(balanceRow?.balance).toBe(120);

    const [transaction] = await db.select().from(transactions);
    expect(transaction?.amount).toBe(120);
    expect(transaction?.reason).toBe("投喂奖励");

    const logs = await db.select().from(interactionLogs);
    expect(logs).toHaveLength(1);
    expect(logs[0]?.type).toBe("feeding");

    const [stat] = await db.select().from(dailyStats);
    expect(stat?.feedingCount).toBe(1);

    expect(generator.requests[0]?.messages[0]?.images?.[0]).toEqual(IMAGE);
  });

  test("没有节日图时回落到默认回应图", async () => {
    const play = makePlay(db);
    const result = await play.feed({
      userId: "u1",
      displayName: "小明",
      image: IMAGE,
      isDeveloper: false,
      now: NOW,
    });
    expect(result.imageUrl).toBe(DEFAULT_FEEDING_IMAGE);
  });
});

describe("confess", () => {
  test("冷却中拒绝；开发者绕过冷却与每日次数", async () => {
    await insertLog("u1", "confession", new Date(NOW.getTime() - 3600_000));
    for (const hours of [4, 5, 6]) {
      await insertLog(
        "u1",
        "confession",
        new Date(NOW.getTime() - hours * 3600_000),
      );
    }
    const play = makePlay(db);
    const input = {
      userId: "u1",
      displayName: "小明",
      text: "对不起",
      now: NOW,
    };

    await expect(
      play.confess({ ...input, isDeveloper: false }),
    ).rejects.toThrow(UserError);

    const result = await play.confess({ ...input, isDeveloper: true });
    expect(result.affectionChange).toBe(0);
  });

  test("今日第 4 次忏悔被拒", async () => {
    for (const hours of [4, 5, 6]) {
      await insertLog(
        "u1",
        "confession",
        new Date(NOW.getTime() - hours * 3600_000),
      );
    }
    const play = makePlay(db);

    await expect(
      play.confess({
        userId: "u1",
        displayName: "小明",
        text: "对不起",
        isDeveloper: false,
        now: NOW,
      }),
    ).rejects.toThrow(UserError);
  });

  test("好感度已达 20 时不再加分，但仍记录本次忏悔", async () => {
    await db.insert(affection).values({ userId: "u1", points: 25 });
    const generator = scriptedGenerator(["我相信你<affection:+5>"]);
    const play = makePlay(db, { generator });

    const result = await play.confess({
      userId: "u1",
      displayName: "小明",
      text: "我做错了",
      isDeveloper: false,
      now: NOW,
    });

    expect(result.affectionChange).toBe(0);
    expect(result.points).toBe(25);
    expect(result.text).toBe("我相信你");

    const [row] = await db.select().from(affection);
    expect(row?.points).toBe(25);
    const logs = await db.select().from(interactionLogs);
    expect(logs).toHaveLength(1);
    const [stat] = await db.select().from(dailyStats);
    expect(stat?.confessionCount).toBe(1);
  });

  test("负值只展示不扣分；正值累加", async () => {
    await db.insert(affection).values({ userId: "u1", points: 10 });
    const generator = scriptedGenerator([
      "哼<开心><affection:-5>",
      "好吧<affection:+3>",
    ]);
    const play = makePlay(db, { generator });

    const negative = await play.confess({
      userId: "u2",
      displayName: "小红",
      text: "对不起",
      isDeveloper: false,
      now: NOW,
    });
    expect(negative.affectionChange).toBe(-5);
    expect(negative.points).toBe(0);

    const own = await play.confess({
      userId: "u1",
      displayName: "小明",
      text: "我真的知道错了",
      isDeveloper: false,
      now: NOW,
    });
    expect(own.affectionChange).toBe(3);
    expect(own.points).toBe(13);
    expect(own.text).toBe("好吧");

    const [row] = await db.select().from(affection);
    expect(row?.points).toBe(13);
  });

  test("忏悔人设删掉了 nsfw 与绝对规则段，并注入宽容准则", async () => {
    const generator = scriptedGenerator(["嗯<affection:+1>"]);
    const play = createPlay({
      db,
      embedder: fixedEmbedder(),
      generator,
      persona: async () => ({
        prompt:
          "<ABSOLUTE_RULES>不许</ABSOLUTE_RULES>\n<character>nsfw社区</character>\n<behavioral_guidelines>\n原规则\n</behavioral_guidelines>",
      }),
      responseImage: async () => "https://festival/confession.png",
      identity: { botName: "类脑娘", currencyName: "类脑币" },
    });

    const result = await play.confess({
      userId: "u1",
      displayName: "小明",
      text: "对不起",
      isDeveloper: false,
      now: NOW,
    });

    const system = generator.requests[0]?.system ?? "";
    expect(system).not.toContain("<ABSOLUTE_RULES>");
    expect(system).not.toContain("nsfw");
    expect(system).toContain("特殊场景：忏悔");
    expect(result.imageUrl).toBe("https://festival/confession.png");
  });
});
