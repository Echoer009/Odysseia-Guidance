import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Db } from "@bg/db";
import {
  balances,
  closeTestDb,
  createTestDb,
  festivalContributions,
  festivalState,
  transactions,
} from "@bg/db";
import { createFestivalService } from "./service.ts";
import type { FactionItem, FestivalDef } from "./types.ts";
import { FESTIVALS } from "./registry.ts";

let db: Db;

beforeEach(async () => {
  db = await createTestDb();
});

afterEach(async () => {
  await closeTestDb(db);
});

const item: FactionItem = {
  id: "gift",
  name: "礼物",
  description: "",
  price: 50,
  points: 25,
  tier: "beginner",
};

function festival(overrides: Partial<FestivalDef> = {}): FestivalDef {
  return {
    id: "test_festival",
    name: "测试节",
    description: "",
    start: "2026-01-01T00:00:00+08:00",
    end: "2026-01-10T00:00:00+08:00",
    theme: { color: 1 },
    ...overrides,
  };
}

describe("createFestivalService.current", () => {
  test("春节在北京时间零点切到初五的氛围", async () => {
    const service = createFestivalService({ db });
    const before = await service.current(new Date("2026-02-20T15:59:59Z"));
    expect(before?.promptBlock).toContain("大年初四");
    expect(before?.promptBlock).not.toContain("迎财神");

    const boundary = await service.current(new Date("2026-02-20T16:00:00Z"));
    expect(boundary?.promptBlock).toContain("大年初五");
    expect(boundary?.promptBlock).toContain("迎财神");
  });

  test("强制开关无视时间窗，钉阶段和钉阵营优先", async () => {
    const def = festival({
      phases: [
        {
          id: "p1",
          name: "第一阶段",
          start: "2026-01-01T00:00:00+08:00",
          end: "2026-01-05T00:00:00+08:00",
          overlay: { atmosphere: "第一阶段氛围" },
        },
        {
          id: "p2",
          name: "第二阶段",
          start: "2026-01-05T00:00:00+08:00",
          end: "2026-01-10T00:00:00+08:00",
          overlay: { atmosphere: "第二阶段氛围" },
        },
      ],
      factions: [
        { id: "f1", name: "阵营一", description: "", overlay: {}, items: [item] },
        { id: "f2", name: "阵营二", description: "", overlay: {}, items: [item] },
      ],
    });
    const service = createFestivalService({ db, festivals: [def] });

    const outside = new Date("2026-02-01T00:00:00+08:00");
    expect(await service.current(outside)).toBeUndefined();

    await service.setEnabled(def.id, true);
    expect(await service.current(outside)).toBeDefined();

    await service.forcePhase(def.id, "p2");
    await service.forceFaction(def.id, "f2");
    const forced = await service.current(outside);
    expect(forced?.promptBlock).toContain('phase="第二阶段"');
    expect(forced?.promptBlock).toContain('faction="阵营二"');

    await service.setEnabled(def.id, false);
    expect(await service.current(new Date("2026-01-02T00:00:00+08:00"))).toBeUndefined();

    await service.forcePhase(def.id, null);
    await service.forceFaction(def.id, null);
    await service.setEnabled(def.id, null);
    const auto = await service.current(new Date("2026-01-02T00:00:00+08:00"));
    expect(auto?.promptBlock).toContain('phase="第一阶段"');

    await expect(service.forcePhase(def.id, "missing")).rejects.toThrow("没有阶段");
  });

  test("多个节日同时生效时取 start 最晚的", async () => {
    const long = festival({
      id: "long",
      name: "长期活动",
      start: "2026-01-01T00:00:00+08:00",
      end: "2026-12-31T00:00:00+08:00",
    });
    const specific = festival({
      id: "specific",
      name: "具体节日",
      start: "2026-01-05T00:00:00+08:00",
    });
    const service = createFestivalService({ db, festivals: [long, specific] });
    const now = new Date("2026-01-06T00:00:00+08:00");

    expect((await service.current(now))?.name).toBe("具体节日");

    await service.setEnabled("specific", false);
    expect((await service.current(now))?.name).toBe("长期活动");
  });

  test("status 返回定义、阶段、阵营、状态和排行榜", async () => {
    const def = festival({
      phases: [
        {
          id: "p1",
          name: "第一阶段",
          start: "2026-01-01T00:00:00+08:00",
          end: "2026-01-10T00:00:00+08:00",
        },
      ],
      factions: [
        { id: "f1", name: "阵营一", description: "", overlay: {}, items: [item] },
        { id: "f2", name: "阵营二", description: "", overlay: {}, items: [item] },
      ],
    });
    const service = createFestivalService({ db, festivals: [def] });
    await db.insert(festivalContributions).values([
      { festivalId: def.id, factionId: "f1", userId: "a", itemId: "gift", points: 10 },
      { festivalId: def.id, factionId: "f2", userId: "b", itemId: "gift", points: 30 },
    ]);

    const status = await service.status(new Date("2026-01-06T00:00:00+08:00"));

    expect(status.festival?.id).toBe(def.id);
    expect(status.phase?.id).toBe("p1");
    expect(status.faction).toBeUndefined();
    expect(status.state).toEqual({
      enabled: null,
      forcedPhaseId: null,
      forcedFactionId: null,
      winnerFactionId: null,
      settledAt: null,
    });
    expect(status.leaderboard).toEqual([
      { factionId: "f2", name: "阵营二", points: 30 },
      { factionId: "f1", name: "阵营一", points: 10 },
    ]);

    await expect(service.setEnabled("missing", true)).rejects.toThrow("没有这个节日");
  });

  test("胜者展示期：未结算不生效，结算后阵营为胜者且无阶段，超过天数失效", async () => {
    const def = festival({
      winnerShowcase: { days: 3 },
      factions: [
        { id: "f1", name: "阵营一", description: "", overlay: {}, items: [item] },
        { id: "f2", name: "阵营二", description: "", overlay: {}, items: [item] },
      ],
    });
    const service = createFestivalService({ db, festivals: [def] });
    const duringShowcase = new Date("2026-01-11T00:00:00+08:00");

    expect(await service.current(duringShowcase)).toBeUndefined();
    expect(await db.select().from(festivalState)).toEqual([]);

    await db.insert(festivalContributions).values([
      { festivalId: def.id, factionId: "f1", userId: "a", itemId: "gift", points: 10 },
      { festivalId: def.id, factionId: "f2", userId: "b", itemId: "gift", points: 30 },
    ]);

    const showcased = await service.current(duringShowcase);
    expect(showcased?.name).toBe("测试节");
    expect(showcased?.promptBlock).toContain('faction="阵营二"');
    expect(showcased?.promptBlock).not.toContain('phase="');

    const status = await service.status(duringShowcase);
    expect(status.faction?.id).toBe("f2");
    expect(status.phase).toBeUndefined();

    const [state] = await db.select().from(festivalState);
    expect(state!.winnerFactionId).toBe("f2");
    expect(state!.settledAt).not.toBeNull();

    await expect(
      service.contribute({
        userId: "u1",
        factionId: "f2",
        itemId: item.id,
        now: duringShowcase,
      }),
    ).rejects.toThrow("已经结束");

    expect(await service.current(new Date("2026-01-13T00:00:00+08:00"))).toBeUndefined();
  });

  test("结算出的胜者会作为当前阵营", async () => {
    const def = festival({
      factions: [
        { id: "f1", name: "阵营一", description: "", overlay: {}, items: [item] },
        { id: "f2", name: "阵营二", description: "", overlay: {}, items: [item] },
      ],
    });
    await db.insert(festivalState).values({ festivalId: def.id, winnerFactionId: "f2" });
    const service = createFestivalService({ db, festivals: [def] });

    const current = await service.current(new Date("2026-01-06T00:00:00+08:00"));
    expect(current?.promptBlock).toContain('faction="阵营二"');
  });
});

describe("createFestivalService.contribute", () => {
  function def(): FestivalDef {
    return festival({
      factions: [{ id: "f1", name: "阵营一", description: "", overlay: {}, items: [item] }],
    });
  }

  test("扣余额、写流水、写贡献在同一事务里", async () => {
    const service = createFestivalService({ db, festivals: [def()] });
    await db.insert(balances).values({ userId: "u1", balance: 1000 });
    const now = new Date("2026-01-06T00:00:00+08:00");

    const result = await service.contribute({
      userId: "u1",
      factionId: "f1",
      itemId: item.id,
      now,
    });
    expect(result).toEqual({ ok: true, points: 25, balance: 950 });

    const [balance] = await db.select().from(balances);
    expect(balance!.balance).toBe(950);
    const [transaction] = await db.select().from(transactions);
    expect(transaction!.userId).toBe("u1");
    expect(transaction!.amount).toBe(-50);
    const [contribution] = await db.select().from(festivalContributions);
    expect(contribution!.festivalId).toBe("test_festival");
    expect(contribution!.factionId).toBe("f1");
    expect(contribution!.itemId).toBe("gift");
    expect(contribution!.points).toBe(25);
  });

  test("gacha 在 pointsRange 内随机取整并记实际点数", async () => {
    const gacha: FactionItem = {
      id: "gacha",
      name: "盲盒",
      description: "",
      price: 300,
      points: 10,
      tier: "gacha",
      pointsRange: [10, 100],
    };
    const def = festival({
      factions: [{ id: "f1", name: "阵营一", description: "", overlay: {}, items: [gacha] }],
    });
    const service = createFestivalService({ db, festivals: [def], random: () => 0.5 });
    await db.insert(balances).values({ userId: "u1", balance: 1000 });

    const result = await service.contribute({
      userId: "u1",
      factionId: "f1",
      itemId: gacha.id,
      now: new Date("2026-01-06T00:00:00+08:00"),
    });
    expect(result).toEqual({ ok: true, points: 55, balance: 700 });

    const [contribution] = await db.select().from(festivalContributions);
    expect(contribution!.points).toBe(55);
  });

  test("余额不足时不写流水和贡献", async () => {
    const service = createFestivalService({ db, festivals: [def()] });
    await db.insert(balances).values({ userId: "poor", balance: 10 });

    const result = await service.contribute({
      userId: "poor",
      factionId: "f1",
      itemId: item.id,
      now: new Date("2026-01-06T00:00:00+08:00"),
    });
    expect(result).toEqual({ ok: false, reason: "insufficient" });

    const [balance] = await db.select().from(balances);
    expect(balance!.balance).toBe(10);
    expect(await db.select().from(transactions)).toEqual([]);
    expect(await db.select().from(festivalContributions)).toEqual([]);
  });

  test("节日未生效或阵营物品不存在时拒绝", async () => {
    const service = createFestivalService({ db, festivals: [def()] });
    await db.insert(balances).values({ userId: "u1", balance: 1000 });

    await expect(
      service.contribute({
        userId: "u1",
        factionId: "f1",
        itemId: item.id,
        now: new Date("2026-02-01T00:00:00+08:00"),
      }),
    ).rejects.toThrow("当前没有生效的节日");
  });
});

describe("createFestivalService.settleDue", () => {
  test("结算写入胜者且重复调用幂等", async () => {
    const def = festival({
      end: "2026-01-10T00:00:00+08:00",
      factions: [
        { id: "f1", name: "阵营一", description: "", overlay: {}, items: [item] },
        { id: "f2", name: "阵营二", description: "", overlay: {}, items: [item] },
      ],
    });
    const service = createFestivalService({ db, festivals: [def] });
    await db.insert(festivalContributions).values([
      { festivalId: def.id, factionId: "f1", userId: "a", itemId: "gift", points: 30 },
      { festivalId: def.id, factionId: "f2", userId: "b", itemId: "gift", points: 50 },
      { festivalId: def.id, factionId: "f2", userId: "c", itemId: "gift", points: 5 },
    ]);

    const now = new Date("2026-02-01T00:00:00+08:00");
    expect(await service.settleDue(now)).toEqual([
      { festivalId: def.id, factionId: "f2", points: 55 },
    ]);

    const states = await db.select().from(festivalState);
    expect(states).toHaveLength(1);
    expect(states[0]!.winnerFactionId).toBe("f2");
    expect(states[0]!.settledAt).not.toBeNull();

    expect(await service.settleDue(now)).toEqual([]);
    expect(await db.select().from(festivalState)).toHaveLength(1);
  });

  test("真实注册表中已结束且无阵营活动的节日不结算", async () => {
    const service = createFestivalService({ db, festivals: FESTIVALS });
    expect(await service.settleDue(new Date("2027-01-01T00:00:00+08:00"))).toEqual([]);
  });
});
