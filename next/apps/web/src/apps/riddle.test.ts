import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  balances,
  closeTestDb,
  createTestDb,
  riddleLog,
  riddleStates,
  transactions,
  type Db,
} from "@bg/db";
import type { DiscordAuth } from "../discord.ts";
import { HttpError, type WebApp } from "../http.ts";
import { answerRiddle, createRiddleApp, startRiddle } from "./riddle.ts";

let db: Db;

beforeEach(async () => {
  db = await createTestDb();
});

afterEach(async () => {
  await closeTestDb(db);
});

function fakeAuth(userId = "u1", nicknames: Record<string, string> = {}): DiscordAuth {
  return {
    tokenRoute: {
      method: "POST",
      path: "/api/token",
      handler: () => new Response(null, { status: 204 }),
    },
    async user() {
      return { id: userId, username: "tester", globalName: null, avatar: null };
    },
    async nickname(id) {
      return nicknames[id] ?? null;
    },
  };
}

function app(auth: DiscordAuth = fakeAuth(), random: () => number = () => 0): WebApp {
  return createRiddleApp({ db, auth, random });
}

interface StateBody {
  success: boolean;
  state: {
    user_id: string;
    has_riddle: boolean;
    riddle_id: string | null;
    question: string | null;
    wrong_count: number;
    hint: string | null;
    streak: number;
    daily_remaining: number;
    total_solved: number;
    balance: number;
  };
}

async function call(
  web: WebApp,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<Response> {
  const route = web.routes.find((item) => item.method === method && item.path === path);
  if (!route) throw new Error(`missing route ${method} ${path}`);
  const init: RequestInit =
    body === undefined
      ? { method }
      : {
          method,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        };
  return route.handler(new Request(`http://localhost${path}`, init), {});
}

async function postState(web: WebApp, path: string): Promise<StateBody> {
  return (await (await call(web, "POST", path)).json()) as StateBody;
}

async function expectHttpError(
  promise: Promise<Response>,
  status: number,
  detail: string,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(status);
    expect((error as HttpError).message).toBe(detail);
    return;
  }
  throw new Error(`expected HttpError ${status}`);
}

describe("灯谜开始", () => {
  test("start 发题并占用今日次数", async () => {
    const web = app();
    const first = await postState(web, "/api/riddle/start");

    expect(first.success).toBe(true);
    expect(first.state.has_riddle).toBe(true);
    expect(first.state.riddle_id).toBe("r001");
    expect(first.state.question).toContain("有时落在山腰");
    expect(first.state.daily_remaining).toBe(14);
    expect(first.state.streak).toBe(0);
    expect(first.state.balance).toBe(0);
  });

  test("第 16 题返回上限错误", async () => {
    const web = app();
    for (let index = 0; index < 15; index += 1) {
      const started = await postState(web, "/api/riddle/start");
      expect(started.state.daily_remaining).toBe(14 - index);
      await call(web, "POST", "/api/riddle/giveup");
    }

    await expectHttpError(
      call(web, "POST", "/api/riddle/start"),
      429,
      "今天的 15 道灯谜已经猜完啦，明月不改，明天再来！",
    );
  });

  test("换题每天最多 3 次，换题清零连对", async () => {
    const web = app();
    await postState(web, "/api/riddle/start");
    const solved = (await (
      await call(web, "POST", "/api/riddle/answer", { text: "月亮" })
    ).json()) as { state: StateBody["state"] };
    expect(solved.state.streak).toBe(1);

    await postState(web, "/api/riddle/start");
    const firstSwap = await postState(web, "/api/riddle/start");
    expect(firstSwap.state.riddle_id).toBe("r002");
    expect(firstSwap.state.streak).toBe(0);

    await postState(web, "/api/riddle/start");
    await postState(web, "/api/riddle/start");
    await expectHttpError(
      call(web, "POST", "/api/riddle/start"),
      429,
      "今日换题次数已用完（最多 3 次），安心猜这一题吧！",
    );

    const swaps = (await db.select().from(riddleLog)).filter(
      (row) => row.riddleId === "__swap__",
    );
    expect(swaps).toHaveLength(3);
    expect(swaps.every((row) => row.solved === false && row.coinsDelta === 0)).toBe(true);
  });
});

describe("灯谜回答", () => {
  test("答错累计；第三次答错后状态里出现提示", async () => {
    const web = app();
    await postState(web, "/api/riddle/start");

    const first = (await (
      await call(web, "POST", "/api/riddle/answer", { text: "星星" })
    ).json()) as { correct: boolean; wrong_count: number; hint: string | null };
    expect(first.correct).toBe(false);
    expect(first.wrong_count).toBe(1);
    expect(first.hint).toBeNull();

    await call(web, "POST", "/api/riddle/answer", { text: "星星" });
    const third = (await (
      await call(web, "POST", "/api/riddle/answer", { text: "星星" })
    ).json()) as {
      wrong_count: number;
      hint: string | null;
      state: StateBody["state"];
    };
    expect(third.wrong_count).toBe(3);
    expect(third.hint).toBe("嫦娥就住在它上面");
    expect(third.state.wrong_count).toBe(3);
    expect(third.state.hint).toBe("嫦娥就住在它上面");

    const state = (await (await call(web, "GET", "/api/riddle/state")).json()) as StateBody;
    expect(state.state.wrong_count).toBe(3);
    expect(state.state.hint).toBe("嫦娥就住在它上面");
  });

  test("空答案和没有进行中的题都报错", async () => {
    const web = app();
    await expectHttpError(
      call(web, "POST", "/api/riddle/answer", { text: "   " }),
      400,
      "答案不能为空",
    );
    await expectHttpError(
      call(web, "POST", "/api/riddle/answer", { text: "月亮" }),
      400,
      "当前没有进行中的灯谜，请先开始一题",
    );
  });

  test("答对按连对发币，最高 200，余额与流水一致", async () => {
    const web = app();
    const rewards: number[] = [];
    for (let index = 0; index < 8; index += 1) {
      await postState(web, "/api/riddle/start");
      const answered = (await (
        await call(web, "POST", "/api/riddle/answer", { text: "  月  亮 " })
      ).json()) as {
        correct: boolean;
        answer: string;
        reward: number;
        new_balance: number;
        state: StateBody["state"];
      };
      expect(answered.correct).toBe(true);
      expect(answered.answer).toBe("月亮");
      expect(answered.state.streak).toBe(index + 1);
      expect(answered.new_balance).toBe(answered.state.balance);
      rewards.push(answered.reward);
    }

    expect(rewards).toEqual([80, 100, 120, 140, 160, 180, 200, 200]);

    const [wallet] = await db.select().from(balances);
    expect(wallet!.balance).toBe(1180);
    const ledger = await db.select().from(transactions);
    expect(ledger).toHaveLength(8);
    expect(ledger.every((row) => row.reason === "猜灯谜奖励")).toBe(true);
    expect(ledger.reduce((sum, row) => sum + row.amount, 0)).toBe(1180);

    const solved = (await db.select().from(riddleLog)).filter((row) => row.solved);
    expect(solved).toHaveLength(8);
    expect(solved.map((row) => row.coinsDelta)).toEqual(rewards);
    expect(solved.every((row) => row.riddleId === "r001")).toBe(true);
  });
});

describe("灯谜放弃", () => {
  test("公布答案并清零连对", async () => {
    const web = app();
    await postState(web, "/api/riddle/start");
    await call(web, "POST", "/api/riddle/answer", { text: "月亮" });
    await postState(web, "/api/riddle/start");

    const gaveUp = (await (await call(web, "POST", "/api/riddle/giveup")).json()) as {
      success: boolean;
      answer: string;
      state: StateBody["state"];
    };
    expect(gaveUp.answer).toBe("月亮");
    expect(gaveUp.state.streak).toBe(0);
    expect(gaveUp.state.has_riddle).toBe(false);

    const again = (await (await call(web, "POST", "/api/riddle/giveup")).json()) as {
      message: string;
      state: StateBody["state"];
    };
    expect(again.message).toBe("No active riddle.");
    expect(again.state.streak).toBe(0);

    const logs = await db.select().from(riddleLog);
    expect(
      logs.some(
        (row) => row.riddleId === "r001" && !row.solved && row.coinsDelta === 0,
      ),
    ).toBe(true);
  });
});

describe("跨越北京日期", () => {
  test("新的一天每日次数归零", async () => {
    await db.insert(riddleStates).values({
      userId: "u1",
      currentRiddleId: null,
      streak: 2,
      dailyCount: 15,
      dailyDate: "2026-12-07",
      totalSolved: 6,
    });

    // 北京时间 2026-12-08 00:30
    const nextDay = new Date("2026-12-07T16:30:00Z");
    const { state } = await startRiddle(db, "u1", nextDay, () => 0);
    expect(state.dailyDate).toBe("2026-12-08");
    expect(state.dailyCount).toBe(1);
    expect(state.currentRiddleId).toBe("r001");
    expect(state.totalSolved).toBe(6);

    const [persisted] = await db.select().from(riddleStates);
    expect(persisted!.dailyDate).toBe("2026-12-08");
    expect(persisted!.dailyCount).toBe(1);
  });
});

describe("灯谜排行榜", () => {
  test("按解出数排序并附带昵称", async () => {
    const now = new Date("2026-12-08T04:00:00Z");
    for (const userId of ["u1", "u1", "u2"]) {
      const { state } = await startRiddle(db, userId, now, () => 0);
      await answerRiddle(db, userId, "月亮", now);
      expect(state.currentRiddleId).toBe("r001");
    }

    const web = app(fakeAuth("u1", { u1: "小明", u2: "小红" }));
    const body = (await (
      await call(web, "GET", "/api/riddle/leaderboard")
    ).json()) as {
      leaderboard: { user_id: string; solved: number; streak: number; username: string | null }[];
    };

    expect(body.leaderboard).toEqual([
      { user_id: "u1", solved: 2, streak: 2, username: "小明" },
      { user_id: "u2", solved: 1, streak: 1, username: "小红" },
    ]);
  });
});

