import { and, count, desc, eq, gt, gte } from "drizzle-orm";
import {
  beijingDate,
  lockUser,
  postBalance,
  readBalance,
  riddleLog,
  riddleStates,
  type Db,
  type DbTx,
} from "@bg/db";
import type { DiscordAuth } from "../discord.ts";
import { HttpError, json, readJson, type WebApp } from "../http.ts";
import riddleBank from "./data/riddles.json";

/** 每日最多领取的灯谜数 */
const MAX_DAILY_RIDDLES = 15;
/** 每日换题次数上限 */
const MAX_DAILY_SWAPS = 3;
/** 答对基础奖励 */
const BASE_REWARD = 80;
/** 每连对一题的额外奖励 */
const STREAK_BONUS = 20;
/** 单题奖励上限 */
const MAX_REWARD = 200;
/** 答错几次后给出提示 */
const HINT_AFTER_WRONG = 3;
/** riddle_log 中标记“换题”事件的哨兵 ID */
const SWAP_LOG_ID = "__swap__";

interface Riddle {
  id: string;
  question: string;
  answer: string;
  hint: string;
}

const RIDDLES = riddleBank as Riddle[];
const RIDDLES_BY_ID = new Map(RIDDLES.map((riddle) => [riddle.id, riddle] as const));

type RiddleState = typeof riddleStates.$inferSelect;

interface RiddleDeps {
  db: Db;
  auth: DiscordAuth;
  random?: () => number;
}

function pickRiddle(excludeId: string | null, random: () => number): Riddle {
  const pool = RIDDLES.filter((riddle) => riddle.id !== excludeId);
  const list = pool.length > 0 ? pool : RIDDLES;
  const index = Math.min(list.length - 1, Math.floor(random() * list.length));
  return list[index]!;
}

/** 大小写与空白不敏感的答案规范化 */
function normalizeAnswer(text: string): string {
  return text.replace(/\s+/g, "").toLowerCase();
}

async function saveState(tx: DbTx, state: RiddleState): Promise<void> {
  await tx
    .insert(riddleStates)
    .values(state)
    .onConflictDoUpdate({
      target: riddleStates.userId,
      set: {
        currentRiddleId: state.currentRiddleId,
        wrongCount: state.wrongCount,
        streak: state.streak,
        dailyCount: state.dailyCount,
        dailyDate: state.dailyDate,
        totalSolved: state.totalSolved,
      },
    });
}

/** 加载状态；跨北京日期时把每日计数归零并落库 */
async function loadState(tx: DbTx, userId: string, now: Date): Promise<RiddleState> {
  const rows = await tx
    .select()
    .from(riddleStates)
    .where(eq(riddleStates.userId, userId))
    .limit(1);
  const today = beijingDate(now);
  const state: RiddleState = rows[0] ?? {
    userId,
    currentRiddleId: null,
    wrongCount: 0,
    streak: 0,
    dailyCount: 0,
    dailyDate: today,
    totalSolved: 0,
  };
  if (state.dailyDate !== today) {
    state.dailyCount = 0;
    state.dailyDate = today;
    await saveState(tx, state);
  }
  return state;
}

/** 北京今日零点 */
function beijingDayStart(now: Date): Date {
  return new Date(`${beijingDate(now)}T00:00:00+08:00`);
}

function serializeState(state: RiddleState, balance: number) {
  const riddle = state.currentRiddleId
    ? RIDDLES_BY_ID.get(state.currentRiddleId)
    : undefined;
  return {
    user_id: state.userId,
    has_riddle: riddle !== undefined,
    riddle_id: riddle?.id ?? null,
    question: riddle?.question ?? null,
    wrong_count: state.wrongCount,
    hint: riddle && state.wrongCount >= HINT_AFTER_WRONG ? riddle.hint : null,
    streak: state.streak,
    daily_remaining: Math.max(0, MAX_DAILY_RIDDLES - state.dailyCount),
    total_solved: state.totalSolved,
    balance,
  };
}

/** 开始新题 / 换题（换题每日限 3 次，总题数每日限 15 题） */
export async function startRiddle(
  db: Db,
  userId: string,
  now: Date,
  random: () => number,
) {
  return db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const state = await loadState(tx, userId, now);

    if (state.dailyCount >= MAX_DAILY_RIDDLES) {
      throw new HttpError(
        429,
        `今天的 ${MAX_DAILY_RIDDLES} 道灯谜已经猜完啦，明月不改，明天再来！`,
      );
    }

    const currentId = state.currentRiddleId;
    if (currentId) {
      const [swaps] = await tx
        .select({ total: count() })
        .from(riddleLog)
        .where(
          and(
            eq(riddleLog.userId, userId),
            eq(riddleLog.riddleId, SWAP_LOG_ID),
            gte(riddleLog.createdAt, beijingDayStart(now)),
          ),
        );
      if ((swaps?.total ?? 0) >= MAX_DAILY_SWAPS) {
        throw new HttpError(
          429,
          `今日换题次数已用完（最多 ${MAX_DAILY_SWAPS} 次），安心猜这一题吧！`,
        );
      }
      await tx.insert(riddleLog).values({
        userId,
        riddleId: SWAP_LOG_ID,
        solved: false,
        coinsDelta: 0,
        createdAt: now,
      });
      // 换题视为放弃当前题，连对清零
      state.streak = 0;
    }

    const riddle = pickRiddle(currentId, random);
    state.currentRiddleId = riddle.id;
    state.wrongCount = 0;
    state.dailyCount += 1;
    await saveState(tx, state);

    return { state, balance: await readBalance(tx, userId) };
  });
}

/** 提交答案（大小写/空白不敏感的精确匹配） */
export async function answerRiddle(
  db: Db,
  userId: string,
  rawText: string,
  now: Date,
) {
  const text = rawText.trim();
  if (!text) throw new HttpError(400, "答案不能为空");

  return db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const state = await loadState(tx, userId, now);
    const riddle = state.currentRiddleId
      ? RIDDLES_BY_ID.get(state.currentRiddleId)
      : undefined;
    if (!riddle) {
      throw new HttpError(400, "当前没有进行中的灯谜，请先开始一题");
    }

    if (normalizeAnswer(text) === normalizeAnswer(riddle.answer)) {
      const newStreak = state.streak + 1;
      const reward = Math.min(BASE_REWARD + (newStreak - 1) * STREAK_BONUS, MAX_REWARD);
      const { balance } = await postBalance(tx, userId, reward, "猜灯谜奖励", now);

      state.streak = newStreak;
      state.totalSolved += 1;
      state.currentRiddleId = null;
      state.wrongCount = 0;
      await saveState(tx, state);
      await tx.insert(riddleLog).values({
        userId,
        riddleId: riddle.id,
        solved: true,
        coinsDelta: reward,
        createdAt: now,
      });

      return { correct: true as const, riddle, reward, state, balance };
    }

    state.wrongCount += 1;
    await saveState(tx, state);
    return {
      correct: false as const,
      riddle,
      state,
      balance: await readBalance(tx, userId),
    };
  });
}

/** 放弃当前题，连对清零 */
export async function giveUpRiddle(db: Db, userId: string, now: Date) {
  return db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const state = await loadState(tx, userId, now);
    const riddle = state.currentRiddleId
      ? RIDDLES_BY_ID.get(state.currentRiddleId)
      : undefined;

    if (!riddle) {
      return { riddle: undefined, state, balance: await readBalance(tx, userId) };
    }

    state.currentRiddleId = null;
    state.wrongCount = 0;
    state.streak = 0;
    await saveState(tx, state);
    await tx.insert(riddleLog).values({
      userId,
      riddleId: riddle.id,
      solved: false,
      coinsDelta: 0,
      createdAt: now,
    });

    return { riddle, state, balance: await readBalance(tx, userId) };
  });
}

/** 按 total_solved 排序的前 10 名，附带昵称供前端展示 */
export async function riddleLeaderboard(db: Db, auth: DiscordAuth) {
  const rows = await db
    .select({
      userId: riddleStates.userId,
      solved: riddleStates.totalSolved,
      streak: riddleStates.streak,
    })
    .from(riddleStates)
    .where(gt(riddleStates.totalSolved, 0))
    .orderBy(desc(riddleStates.totalSolved), desc(riddleStates.streak))
    .limit(10);

  return Promise.all(
    rows.map(async (row) => ({
      user_id: row.userId,
      solved: row.solved,
      streak: row.streak,
      username: await auth.nickname(row.userId),
    })),
  );
}

export function createRiddleApp(deps: RiddleDeps): WebApp {
  const random = deps.random ?? Math.random;
  const { db, auth } = deps;

  return {
    name: "riddle",
    port: 8005,
    routes: [
      auth.tokenRoute,
      {
        method: "GET",
        path: "/api/riddle/state",
        async handler(req) {
          const user = await auth.user(req);
          const now = new Date();
          const { state, balance } = await db.transaction(async (tx) => {
            await lockUser(tx, user.id);
            return {
              state: await loadState(tx, user.id, now),
              balance: await readBalance(tx, user.id),
            };
          });
          return json({ success: true, state: serializeState(state, balance) });
        },
      },
      {
        method: "POST",
        path: "/api/riddle/start",
        async handler(req) {
          const user = await auth.user(req);
          const { state, balance } = await startRiddle(db, user.id, new Date(), random);
          return json({ success: true, state: serializeState(state, balance) });
        },
      },
      {
        method: "POST",
        path: "/api/riddle/answer",
        async handler(req) {
          const user = await auth.user(req);
          const body = await readJson<{ text?: unknown }>(req);
          const text = typeof body.text === "string" ? body.text : "";
          const result = await answerRiddle(db, user.id, text, new Date());
          if (result.correct) {
            return json({
              success: true,
              correct: true,
              answer: result.riddle.answer,
              reward: result.reward,
              new_balance: result.balance,
              state: serializeState(result.state, result.balance),
            });
          }
          return json({
            success: true,
            correct: false,
            wrong_count: result.state.wrongCount,
            hint:
              result.state.wrongCount >= HINT_AFTER_WRONG ? result.riddle.hint : null,
            state: serializeState(result.state, result.balance),
          });
        },
      },
      {
        method: "POST",
        path: "/api/riddle/giveup",
        async handler(req) {
          const user = await auth.user(req);
          const result = await giveUpRiddle(db, user.id, new Date());
          if (!result.riddle) {
            return json({
              success: true,
              message: "No active riddle.",
              state: serializeState(result.state, result.balance),
            });
          }
          return json({
            success: true,
            answer: result.riddle.answer,
            state: serializeState(result.state, result.balance),
          });
        },
      },
      {
        method: "GET",
        path: "/api/riddle/leaderboard",
        async handler(req) {
          await auth.user(req);
          return json({
            success: true,
            leaderboard: await riddleLeaderboard(db, auth),
          });
        },
      },
    ],
  };
}
