import { and, asc, desc, eq, gt, sql } from "drizzle-orm";
import { UserError } from "@bg/core";
import {
  createSettingsRepo,
  lockUser,
  postBalance,
  readBalance,
  type Db,
  type DbTx,
} from "@bg/db";
import {
  affection,
  balances,
  blackjackDailyStats,
  dailyStats,
  dailyWarningStats,
  documents,
  loans,
  memoryNotes,
  memberTurns,
  shopItems,
  threadSettings,
  transactions,
  workEvents,
  workStatus,
} from "@bg/db";

export type ShopEffect =
  | "unlock_personal_memory"
  | "contribute_to_world_book"
  | "submit_sell_body_event"
  | "disable_thread_commentor"
  | "enable_thread_commentor"
  | "block_thread_replies"
  | "enable_thread_replies"
  | "view_personal_memory"
  | "manage_conversation_blocks"
  | "clear_personal_memory";

export interface ShopItem {
  id: number;
  name: string;
  description: string;
  price: number;
  category: string;
  effect: ShopEffect | null;
  cgUrls: string[];
}

export type PurchaseOutcome =
  | { kind: "done"; message: string; balance: number; imageUrl?: string }
  | { kind: "notes"; message: string; balance: number; notes: string }
  | { kind: "memory_pass"; balance: number; transactionId: number }
  | { kind: "thread_cooldown"; message: string; balance: number }
  | {
      kind: "form";
      form: "profile" | "world_book" | "sell_body_event";
      price: number;
    };

export interface SlotStatus {
  left: number;
  readyAt?: Date;
}

export interface WorkResult {
  title: string;
  text: string;
  delta: number;
  balance: number;
}

export interface DailyReportItem {
  name: string;
  value: number | undefined;
  text: string;
}

export interface DailyReport {
  /** 北京日期，YYYY-MM-DD */
  date: string;
  items: DailyReportItem[];
}

export interface ThreadCooldown {
  seconds: number | null;
  duration: number | null;
  limit: number | null;
}

export interface EconomyService {
  balance(userId: string): Promise<number>;
  /** 供审核/投稿流程扣款；返回新余额。 */
  charge(userId: string, amount: number, reason: string, now: Date): Promise<number>;
  /** 供审核/投稿流程退款；返回新余额。 */
  refund(userId: string, amount: number, reason: string, now: Date): Promise<number>;
  shop: {
    categories(): Promise<{ name: string; count: number }[]>;
    items(category: string): Promise<ShopItem[]>;
    item(id: number): Promise<ShopItem | undefined>;
    purchase(userId: string, itemId: number, now: Date): Promise<PurchaseOutcome>;
  };
  memoryPass: {
    valid(userId: string, transactionId: number, now: Date): Promise<boolean>;
  };
  loans: {
    current(userId: string): Promise<{ amount: number } | undefined>;
    borrow(userId: string, amount: number, now: Date): Promise<number>;
    repay(userId: string, now: Date): Promise<number>;
  };
  work: {
    status(
      userId: string,
      now: Date,
      isDeveloper: boolean,
    ): Promise<{ work: SlotStatus; sellBody: SlotStatus }>;
    work(userId: string, now: Date, isDeveloper: boolean): Promise<WorkResult>;
    sellBody(userId: string, now: Date, isDeveloper: boolean): Promise<WorkResult>;
  };
  leaderboard: {
    coins(limit: number): Promise<{ userId: string; value: number }[]>;
    sellBody(limit: number): Promise<{ userId: string; value: number }[]>;
  };
  daily: { report(now: Date): Promise<DailyReport> };
  transactions: {
    page(
      userId: string,
      page: number,
      pageSize: number,
    ): Promise<{
      total: number;
      items: { amount: number; reason: string; at: Date }[];
    }>;
  };
  admin: {
    setBalance(
      adminId: string,
      userId: string,
      balance: number,
      now: Date,
    ): Promise<number>;
  };
  threadCooldown: {
    get(userId: string): Promise<ThreadCooldown>;
    set(
      userId: string,
      settings: {
        seconds?: number | null;
        duration?: number | null;
        limit?: number | null;
      },
      now: Date,
    ): Promise<void>;
  };
  rewards: {
    /** 北京日期当天第一次发言才发；返回是否发了。 */
    dailyMessage(userId: string, now: Date): Promise<boolean>;
    /** 返回新余额。 */
    forumPost(userId: string, channelName: string, now: Date): Promise<number>;
  };
}

export interface EconomyDeps {
  db: Db;
  identity: { botName: string; currencyName: string; mascotTitle?: string };
  random?: () => number;
}

const SHOP_EFFECTS: Record<ShopEffect, true> = {
  unlock_personal_memory: true,
  contribute_to_world_book: true,
  submit_sell_body_event: true,
  disable_thread_commentor: true,
  enable_thread_commentor: true,
  block_thread_replies: true,
  enable_thread_replies: true,
  view_personal_memory: true,
  manage_conversation_blocks: true,
  clear_personal_memory: true,
};

const FOOD_CATEGORY = "给类脑娘买点好吃的!";
const MAX_LOAN_AMOUNT = 1000;
const WORK_COOLDOWN_MS = 2 * 3600_000;
const SELL_BODY_COOLDOWN_MS = 3600_000;
const WORK_LIMIT = 3;
const SELL_BODY_LIMIT = 3;
const STREAK_DAYS = 3;
const STREAK_REWARD = 100;
const MEMORY_PASS_WINDOW_MS = 30 * 60_000;
const GOOD_EVENT_CHANCE = 0.25;
const BAD_EVENT_CHANCE = 0.15;
const NOTES_EMBED_LIMIT = 4000;
const BEIJING_OFFSET_MS = 8 * 3600_000;

/** 旧 chat_config.COIN_CONFIG 里的奖励缺省值。 */
const DEFAULT_COIN_CONFIG = {
  DAILY_FIRST_CHAT_REWARD: 50,
  FORUM_POST_REWARD: 200,
};

type CoinConfig = typeof DEFAULT_COIN_CONFIG;

const NOTE_LABELS: Record<string, string> = {
  emotion: "情感",
  status: "状态",
  preference: "偏好",
  positive_event: "正面事件",
};

type Tx = DbTx;

function beijingDate(now: Date): string {
  return new Date(now.getTime() + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

function yesterdayOf(now: Date): string {
  return beijingDate(new Date(now.getTime() - 86_400_000));
}

function parseEffect(value: string | null): ShopEffect | null {
  return value !== null && Object.hasOwn(SHOP_EFFECTS, value)
    ? (value as ShopEffect)
    : null;
}

function cgList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === "string");
  }
  return typeof value === "string" && value.length > 0 ? [value] : [];
}

function toShopItem(row: typeof shopItems.$inferSelect): ShopItem {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? "",
    price: row.price,
    category: row.category,
    effect: parseEffect(row.effectId),
    cgUrls: cgList(row.cgUrl),
  };
}

function formatRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours} 小时`);
  if (minutes > 0) parts.push(`${minutes} 分钟`);
  if (seconds > 0 || parts.length === 0) parts.push(`${seconds} 秒`);
  return parts.join(" ");
}

function insufficient(total: number, balance: number, currencyName: string): UserError {
  return new UserError(
    `你的余额不足！需要 ${total} ${currencyName}，但你只有 ${balance}。`,
  );
}

/** 扣款；余额不足抛 UserError。0 元也记流水（记忆消除器凭证靠它）。 */
async function debit(
  tx: Tx,
  userId: string,
  amount: number,
  reason: string,
  now: Date,
  currencyName: string,
): Promise<{ balance: number; transactionId: number }> {
  const current = await readBalance(tx, userId);
  if (current < amount) throw insufficient(amount, current, currencyName);
  return postBalance(tx, userId, -amount, reason, now);
}

/** 收益结算；负收益最多扣到 0，避免“扣款失败但仍宣称亏损”。 */
async function applyDelta(
  tx: Tx,
  userId: string,
  delta: number,
  reason: string,
  now: Date,
): Promise<{ applied: number; balance: number }> {
  const current = await readBalance(tx, userId);
  const applied = delta < 0 ? -Math.min(current, -delta) : delta;
  if (applied === 0) return { applied: 0, balance: current };
  const { balance } = await postBalance(tx, userId, applied, reason, now);
  return { applied, balance };
}

interface WorkEventRow {
  name: string;
  description: string;
  rewardRangeMin: number;
  rewardRangeMax: number;
  goodEventModifier: number | null;
  goodEventDescription: string | null;
  badEventModifier: number | null;
  badEventDescription: string | null;
}

/** 抽一个事件并掷好坏结果：好事 25%、坏事 15%。 */
function rollEvent<T extends WorkEventRow>(
  events: T[],
  random: () => number,
): { event: T; amount: number; outcome: string } {
  const event = events[Math.min(events.length - 1, Math.floor(random() * events.length))]!;
  const base =
    event.rewardRangeMin + Math.floor(random() * (event.rewardRangeMax - event.rewardRangeMin + 1));
  const roll = random();
  if (roll < GOOD_EVENT_CHANCE && event.goodEventModifier !== null) {
    return { event, amount: Math.trunc(base * event.goodEventModifier), outcome: event.goodEventDescription ?? "" };
  }
  if (roll < GOOD_EVENT_CHANCE + BAD_EVENT_CHANCE && event.badEventModifier !== null) {
    return { event, amount: Math.trunc(base * event.badEventModifier), outcome: event.badEventDescription ?? "" };
  }
  return { event, amount: base, outcome: "" };
}

interface WorkState {
  lastWorkTimestamp: Date | null;
  consecutiveWorkDays: number;
  lastStreakDate: string | null;
  lastSellBodyTimestamp: Date | null;
  workCountToday: number;
  sellBodyCountToday: number;
  lastCountDate: string | null;
  totalSellBodyCount: number;
}

function emptyWorkState(): WorkState {
  return {
    lastWorkTimestamp: null,
    consecutiveWorkDays: 0,
    lastStreakDate: null,
    lastSellBodyTimestamp: null,
    workCountToday: 0,
    sellBodyCountToday: 0,
    lastCountDate: null,
    totalSellBodyCount: 0,
  };
}

async function loadWorkState(
  tx: Tx,
  userId: string,
): Promise<WorkState> {
  const [row] = await tx
    .select()
    .from(workStatus)
    .where(eq(workStatus.userId, userId))
    .limit(1)
    .for("update");
  if (!row) return emptyWorkState();
  const { userId: _id, updatedAt: _updatedAt, ...state } = row;
  return state;
}

async function saveWorkState(
  tx: Tx,
  userId: string,
  state: WorkState,
  now: Date,
): Promise<void> {
  await tx
    .insert(workStatus)
    .values({ userId, ...state, updatedAt: now })
    .onConflictDoUpdate({
      target: workStatus.userId,
      set: { ...state, updatedAt: now },
    });
}

function resetDailyCounts(state: WorkState, today: string): void {
  if (state.lastCountDate !== today) {
    state.workCountToday = 0;
    state.sellBodyCountToday = 0;
    state.lastCountDate = today;
  }
}

function updateStreak(
  state: WorkState,
  today: string,
  now: Date,
): { achieved: boolean; streak: number } {
  if (state.lastStreakDate === today) {
    return { achieved: false, streak: state.consecutiveWorkDays };
  }
  let streak: number;
  if (state.lastStreakDate === null) {
    streak = 1;
  } else if (state.lastStreakDate === yesterdayOf(now)) {
    streak = state.consecutiveWorkDays + 1;
  } else {
    streak = 1;
  }
  const achieved = streak >= STREAK_DAYS;
  state.consecutiveWorkDays = achieved ? 0 : streak;
  state.lastStreakDate = today;
  return { achieved, streak };
}

async function upsertThreadSettings(
  tx: Tx,
  userId: string,
  values: Partial<typeof threadSettings.$inferInsert>,
  now: Date,
): Promise<void> {
  await tx
    .insert(threadSettings)
    .values({ userId, ...values, updatedAt: now })
    .onConflictDoUpdate({
      target: threadSettings.userId,
      set: { ...values, updatedAt: now },
    });
}

async function addAffectionForGift(
  tx: Tx,
  userId: string,
  points: number,
  now: Date,
  botName: string,
): Promise<void> {
  const today = beijingDate(now);
  const [row] = await tx
    .select()
    .from(affection)
    .where(eq(affection.userId, userId))
    .limit(1)
    .for("update");
  if (row?.lastGiftDate === today) {
    throw new UserError(
      `你今天已经送过礼物啦，${botName}很开心，不过明天再来吧！`,
    );
  }
  const next = (row?.points ?? 0) + points;
  if (row) {
    await tx
      .update(affection)
      .set({
        points: next,
        lastGiftDate: today,
        lastInteractionDate: today,
        updatedAt: now,
      })
      .where(eq(affection.userId, userId));
  } else {
    await tx.insert(affection).values({
      userId,
      points: next,
      dailyGain: 0,
      lastUpdateDate: today,
      lastGiftDate: today,
      lastInteractionDate: today,
      updatedAt: now,
    });
  }
}

async function clearPersonalMemory(
  tx: Tx,
  userId: string,
  now: Date,
): Promise<void> {
  const [doc] = await tx
    .select({ id: documents.id, metadata: documents.metadata })
    .from(documents)
    .where(and(eq(documents.kind, "member"), eq(documents.authorId, userId)))
    .limit(1)
    .for("update");
  if (doc) {
    await tx
      .update(documents)
      .set({
        metadata: { ...doc.metadata, personalSummary: null, messageCount: 0 },
        updatedAt: now,
      })
      .where(eq(documents.id, doc.id));
  }
  await tx.delete(memberTurns).where(eq(memberTurns.userId, userId));
}

async function notesFor(userId: string, tx: Tx): Promise<string> {
  const rows = await tx
    .select({
      id: memoryNotes.id,
      category: memoryNotes.category,
      content: memoryNotes.content,
    })
    .from(memoryNotes)
    .where(eq(memoryNotes.userId, userId))
    .orderBy(asc(memoryNotes.category), asc(memoryNotes.createdAt));
  if (rows.length === 0) return "目前还没有记忆笔记。";
  const text = rows
    .map(
      (row) =>
        `[${NOTE_LABELS[row.category] ?? row.category}] (ID:${row.id}) ${row.content}`,
    )
    .join("\n");
  return text.length > NOTES_EMBED_LIMIT
    ? `${text.slice(0, NOTES_EMBED_LIMIT - 3)}...`
    : text;
}

export function createEconomy(deps: EconomyDeps): EconomyService {
  const { db, identity, random = Math.random } = deps;
  const { botName, currencyName, mascotTitle = botName } = identity;
  const settings = createSettingsRepo(db);

  const pickImage = (urls: string[]): string | undefined => {
    if (urls.length === 0) return undefined;
    return urls[Math.min(urls.length - 1, Math.floor(random() * urls.length))];
  };

  async function loadCoinConfig(): Promise<CoinConfig> {
    const override =
      await settings.getOverride<Partial<CoinConfig>>("economy.coin.config");
    return { ...DEFAULT_COIN_CONFIG, ...override };
  }

  async function purchase(
    userId: string,
    itemId: number,
    now: Date,
  ): Promise<PurchaseOutcome> {
    const [row] = await db
      .select()
      .from(shopItems)
      .where(eq(shopItems.id, itemId))
      .limit(1);
    if (!row) throw new UserError("找不到该商品。");
    if (!row.available) throw new UserError("该商品已下架，无法购买。");

    const item = toShopItem(row);
    const cost = item.price;
    const form =
      item.effect === "unlock_personal_memory"
        ? ("profile" as const)
        : item.effect === "contribute_to_world_book"
          ? ("world_book" as const)
          : item.effect === "submit_sell_body_event"
            ? ("sell_body_event" as const)
            : undefined;

    if (form) {
      const [balanceRow] = await db
        .select({ balance: balances.balance })
        .from(balances)
        .where(eq(balances.userId, userId))
        .limit(1);
      const current = balanceRow?.balance ?? 0;
      if (current < cost) throw insufficient(cost, current, currencyName);
      // 填表类商品在提交审核时才扣款，这里只做余额预检。
      return { kind: "form", form, price: cost };
    }

    return db.transaction(async (tx): Promise<PurchaseOutcome> => {
      await lockUser(tx, userId);
      const { balance: newBalance, transactionId } = await debit(
        tx,
        userId,
        cost,
        `购买 1x ${item.name}`,
        now,
        currencyName,
      );
      const imageUrl = pickImage(item.cgUrls);

      if (row.target === "ai" || item.category === FOOD_CATEGORY) {
        const points = Math.max(1, Math.floor(item.price / 10));
        await addAffectionForGift(tx, userId, points, now, botName);
        return {
          kind: "done",
          message:
            row.target === "ai"
              ? ""
              : `你花 ${cost} ${currencyName}请${botName}吃了 **${item.name}**。`,
          balance: newBalance,
          imageUrl,
        };
      }

      switch (item.effect) {
        case "clear_personal_memory":
          await clearPersonalMemory(tx, userId, now);
          return {
            kind: "done",
            message: `一道耀眼的闪光后，${botName}关于 **${item.name}** 的记忆...呃，不对，是${botName}关于你的记忆被清除了。你们可以重新开始了。`,
            balance: newBalance,
            imageUrl,
          };
        case "manage_conversation_blocks":
          return { kind: "memory_pass", balance: newBalance, transactionId };
        case "view_personal_memory": {
          const notes = await notesFor(userId, tx);
          return {
            kind: "notes",
            message: `你与${botName}进行了一次成功的“午后闲谈”。`,
            balance: newBalance,
            notes,
          };
        }
        case "disable_thread_commentor":
          await upsertThreadSettings(tx, userId, { warmupEnabled: false }, now);
          return {
            kind: "done",
            message: `你购买了 **${item.name}**。从此，${botName}将不再暖你的贴。`,
            balance: newBalance,
            imageUrl,
          };
        case "enable_thread_commentor":
          await upsertThreadSettings(tx, userId, { warmupEnabled: true }, now);
          return {
            kind: "done",
            message: `你使用了 **${item.name}**，枯萎的向日葵恢复了生机。${botName}现在会重新暖你的贴了。`,
            balance: newBalance,
            imageUrl,
          };
        case "block_thread_replies":
          await upsertThreadSettings(
            tx,
            userId,
            { blocksThreadReplies: true },
            now,
          );
          return {
            kind: "done",
            message: `你举起了 **${item.name}**，上面写着禁止通行。从此，${botName}将不再进入你的帖子。`,
            balance: newBalance,
            imageUrl,
          };
        case "enable_thread_replies":
          await upsertThreadSettings(
            tx,
            userId,
            {
              blocksThreadReplies: false,
              cooldownSeconds: null,
              cooldownDuration: 60,
              cooldownLimit: 2,
            },
            now,
          );
          return {
            kind: "thread_cooldown",
            message: `你使用了 **${item.name}**，花费了 ${cost} ${currencyName}。现在你创建的所有帖子将默认拥有 **60秒2次** 的发言许可，你也可以随时通过弹出的窗口自定义规则。`,
            balance: newBalance,
          };
        default:
          return {
            kind: "done",
            message: `购买成功！你花费了 ${cost} ${currencyName}购买了 1x **${item.name}**。`,
            balance: newBalance,
            imageUrl,
          };
      }
    });
  }

  async function workOnce(
    userId: string,
    now: Date,
    isDeveloper: boolean,
  ): Promise<WorkResult> {
    return db.transaction(async (tx): Promise<WorkResult> => {
      await lockUser(tx, userId);
      const state = await loadWorkState(tx, userId);
      const today = beijingDate(now);
      resetDailyCounts(state, today);

      if (!isDeveloper) {
        if (state.workCountToday >= WORK_LIMIT) {
          throw new UserError(
            `你今天已经工作了 **${state.workCountToday}** 次，够辛苦了，明天再来吧！`,
          );
        }
        if (state.lastWorkTimestamp) {
          const remaining =
            WORK_COOLDOWN_MS - (now.getTime() - state.lastWorkTimestamp.getTime());
          if (remaining > 0) {
            throw new UserError(
              `你刚打完一份工，正在休息呢。请在 **${formatRemaining(remaining)}** 后再来吧！`,
            );
          }
        }
      }

      const events = await tx
        .select()
        .from(workEvents)
        .where(and(eq(workEvents.eventType, "work"), eq(workEvents.enabled, true)));
      if (events.length === 0) {
        throw new UserError("现在好像没什么工作可做，晚点再来看看吧。");
      }
      const rolled = rollEvent(events, random);
      const { event, outcome } = rolled;
      let delta = rolled.amount;

      state.workCountToday += 1;
      state.lastWorkTimestamp = now;
      const { achieved, streak } = updateStreak(state, today, now);
      if (achieved) delta += STREAK_REWARD;

      const { applied, balance } = await applyDelta(
        tx,
        userId,
        delta,
        "打工奖励",
        now,
      );
      await saveWorkState(tx, userId, state, now);

      let text = `\`\`\`${event.description}\`\`\``;
      if (outcome) text += `\n${outcome}`;
      if (achieved) {
        text += `\n\n🎉 **全勤奖励！** 你已连续打工 **${STREAK_DAYS}** 天，额外获得 **${STREAK_REWARD}** ${currencyName}！`;
        text += "\n你的连续打工记录已重置，期待你再次达成！";
      } else {
        text += `\n\n*你已连续打工 **${streak}** 天。*`;
      }
      return {
        title: `你开始了 **${event.name}** 的工作。`,
        text,
        delta: applied,
        balance,
      };
    });
  }

  async function sellBodyOnce(
    userId: string,
    now: Date,
    isDeveloper: boolean,
  ): Promise<WorkResult> {
    return db.transaction(async (tx): Promise<WorkResult> => {
      await lockUser(tx, userId);
      const state = await loadWorkState(tx, userId);
      const today = beijingDate(now);
      resetDailyCounts(state, today);

      if (!isDeveloper) {
        if (state.sellBodyCountToday >= SELL_BODY_LIMIT) {
          throw new UserError(
            `你今天已经卖了 **${state.sellBodyCountToday}** 次了，身体要紧，明天再来吧！`,
          );
        }
        if (state.lastSellBodyTimestamp) {
          const remaining =
            SELL_BODY_COOLDOWN_MS -
            (now.getTime() - state.lastSellBodyTimestamp.getTime());
          if (remaining > 0) {
            throw new UserError(
              `卖这么多不好吧... **${formatRemaining(remaining)}** 后再卖吧🥵`,
            );
          }
        }
      }

      const events = await tx
        .select()
        .from(workEvents)
        .where(
          and(eq(workEvents.eventType, "sell_body"), eq(workEvents.enabled, true)),
        );
      if (events.length === 0) {
        throw new UserError("今天好像没什么客人，你暂时安全...我是说，真不巧。");
      }
      const { event, amount: reward, outcome } = rollEvent(events, random);

      state.sellBodyCountToday += 1;
      state.totalSellBodyCount += 1;
      state.lastSellBodyTimestamp = now;
      const { applied, balance } = await applyDelta(
        tx,
        userId,
        reward,
        reward < 0 ? "卖屁股亏损" : "卖屁股奖励",
        now,
      );
      await saveWorkState(tx, userId, state, now);

      let text = event.description;
      if (outcome) text += `\n\n${outcome}`;
      return { title: event.name, text, delta: applied, balance };
    });
  }

  return {
    async balance(userId: string): Promise<number> {
      const [row] = await db
        .select({ balance: balances.balance })
        .from(balances)
        .where(eq(balances.userId, userId))
        .limit(1);
      return row?.balance ?? 0;
    },

    async charge(
      userId: string,
      amount: number,
      reason: string,
      now: Date,
    ): Promise<number> {
      return db.transaction(async (tx) => {
        await lockUser(tx, userId);
        return (await debit(tx, userId, amount, reason, now, currencyName)).balance;
      });
    },

    async refund(
      userId: string,
      amount: number,
      reason: string,
      now: Date,
    ): Promise<number> {
      return db.transaction(async (tx) => {
        await lockUser(tx, userId);
        const { balance } = await applyDelta(tx, userId, amount, reason, now);
        return balance;
      });
    },

    shop: {
      async categories() {
        const rows = await db
          .select({
            name: shopItems.category,
            count: sql<number>`count(*)::int`,
          })
          .from(shopItems)
          .where(eq(shopItems.available, true))
          .groupBy(shopItems.category)
          .orderBy(asc(shopItems.category));
        return rows;
      },
      async items(category: string) {
        const rows = await db
          .select()
          .from(shopItems)
          .where(
            and(eq(shopItems.category, category), eq(shopItems.available, true)),
          )
          .orderBy(asc(shopItems.price), asc(shopItems.id));
        return rows.map(toShopItem);
      },
      async item(id: number) {
        const [row] = await db
          .select()
          .from(shopItems)
          .where(eq(shopItems.id, id))
          .limit(1);
        return row ? toShopItem(row) : undefined;
      },
      purchase,
    },

    memoryPass: {
      async valid(
        userId: string,
        transactionId: number,
        now: Date,
      ): Promise<boolean> {
        const [row] = await db
          .select({
            amount: transactions.amount,
            reason: transactions.reason,
            timestamp: transactions.timestamp,
          })
          .from(transactions)
          .where(
            and(
              eq(transactions.id, transactionId),
              eq(transactions.userId, userId),
            ),
          )
          .limit(1);
        if (!row) return false;
        const age = now.getTime() - row.timestamp.getTime();
        if (age < 0 || age > MEMORY_PASS_WINDOW_MS) return false;
        if (row.amount > 0) return false;
        const erasers = await db
          .select({ name: shopItems.name })
          .from(shopItems)
          .where(eq(shopItems.effectId, "manage_conversation_blocks"));
        return erasers.some(
          (eraser) => row.reason === `购买 1x ${eraser.name}`,
        );
      },
    },

    loans: {
      async current(userId: string) {
        const [row] = await db
          .select({ amount: loans.amount })
          .from(loans)
          .where(and(eq(loans.userId, userId), eq(loans.status, "active")))
          .orderBy(desc(loans.id))
          .limit(1);
        return row ? { amount: row.amount } : undefined;
      },

      async borrow(userId: string, amount: number, now: Date): Promise<number> {
        if (!Number.isInteger(amount)) {
          throw new UserError("❌ 金额必须是有效的数字。");
        }
        if (amount <= 0) throw new UserError("❌ 借款金额必须是正数。");
        if (amount > MAX_LOAN_AMOUNT) {
          throw new UserError(
            `❌ 单次最多只能借 ${MAX_LOAN_AMOUNT} ${currencyName}。`,
          );
        }
        return db.transaction(async (tx) => {
          await lockUser(tx, userId);
          const [active] = await tx
            .select({ amount: loans.amount })
            .from(loans)
            .where(and(eq(loans.userId, userId), eq(loans.status, "active")))
            .orderBy(desc(loans.id))
            .limit(1)
            .for("update");
          if (active) {
            throw new UserError(
              `❌ 你还有一笔 **${active.amount}** ${currencyName}的借款尚未还清，请先还款。`,
            );
          }
          const { balance } = await applyDelta(tx, userId, amount, "从系统借款", now);
          await tx.insert(loans).values({ userId, amount, createdAt: now });
          return balance;
        });
      },

      async repay(userId: string, now: Date): Promise<number> {
        return db.transaction(async (tx) => {
          await lockUser(tx, userId);
          const [loan] = await tx
            .select({ id: loans.id, amount: loans.amount })
            .from(loans)
            .where(and(eq(loans.userId, userId), eq(loans.status, "active")))
            .orderBy(desc(loans.id))
            .limit(1)
            .for("update");
          if (!loan) {
            throw new UserError("❌ 你当前没有需要偿还的贷款。");
          }
          const current = await readBalance(tx, userId);
          if (current < loan.amount) {
            throw new UserError(
              `❌ 你的余额不足以偿还贷款。需要 **${loan.amount}**，你只有 **${current}**。`,
            );
          }
          const { balance: next } = await postBalance(tx, userId, -loan.amount, "偿还系统贷款", now);
          await tx
            .update(loans)
            .set({ status: "paid", paidAt: now })
            .where(eq(loans.id, loan.id));
          return next;
        });
      },
    },

    work: {
      async status(userId: string, now: Date, isDeveloper: boolean) {
        const [row] = await db
          .select()
          .from(workStatus)
          .where(eq(workStatus.userId, userId))
          .limit(1);
        if (isDeveloper) {
          return {
            work: { left: Number.POSITIVE_INFINITY },
            sellBody: { left: Number.POSITIVE_INFINITY },
          };
        }
        const today = beijingDate(now);
        const workCount =
          row?.lastCountDate === today ? (row?.workCountToday ?? 0) : 0;
        const sellCount =
          row?.lastCountDate === today ? (row?.sellBodyCountToday ?? 0) : 0;
        const readyAt =
          row?.lastWorkTimestamp &&
          row.lastWorkTimestamp.getTime() + WORK_COOLDOWN_MS > now.getTime()
            ? new Date(row.lastWorkTimestamp.getTime() + WORK_COOLDOWN_MS)
            : undefined;
        const sellReadyAt =
          row?.lastSellBodyTimestamp &&
          row.lastSellBodyTimestamp.getTime() + SELL_BODY_COOLDOWN_MS >
            now.getTime()
            ? new Date(
                row.lastSellBodyTimestamp.getTime() + SELL_BODY_COOLDOWN_MS,
              )
            : undefined;
        return {
          work: {
            left: Math.max(0, WORK_LIMIT - workCount),
            ...(readyAt ? { readyAt } : {}),
          },
          sellBody: {
            left: Math.max(0, SELL_BODY_LIMIT - sellCount),
            ...(sellReadyAt ? { readyAt: sellReadyAt } : {}),
          },
        };
      },
      work: workOnce,
      sellBody: sellBodyOnce,
    },

    leaderboard: {
      async coins(limit: number) {
        const rows = await db
          .select({ userId: balances.userId, value: balances.balance })
          .from(balances)
          .where(gt(balances.balance, 0))
          .orderBy(desc(balances.balance), asc(balances.userId))
          .limit(Math.max(0, Math.trunc(limit)));
        return rows;
      },
      async sellBody(limit: number) {
        const rows = await db
          .select({
            userId: workStatus.userId,
            value: workStatus.totalSellBodyCount,
          })
          .from(workStatus)
          .where(gt(workStatus.totalSellBodyCount, 0))
          .orderBy(desc(workStatus.totalSellBodyCount), asc(workStatus.userId))
          .limit(Math.max(0, Math.trunc(limit)));
        return rows;
      },
    },

    daily: {
      async report(now: Date): Promise<DailyReport> {
        const date = beijingDate(now);
        const [workAgg] = await db
          .select({
            total: sql<number>`coalesce(sum(${workStatus.workCountToday}), 0)::int`,
          })
          .from(workStatus)
          .where(eq(workStatus.lastCountDate, date));
        const [sellAgg] = await db
          .select({
            total: sql<number>`coalesce(sum(${workStatus.sellBodyCountToday}), 0)::int`,
          })
          .from(workStatus)
          .where(eq(workStatus.lastCountDate, date));
        const [stats] = await db
          .select()
          .from(dailyStats)
          .where(eq(dailyStats.statDate, date))
          .limit(1);
        const [warning] = await db
          .select()
          .from(dailyWarningStats)
          .where(eq(dailyWarningStats.statDate, date))
          .limit(1);
        const [blackjack] = await db
          .select()
          .from(blackjackDailyStats)
          .where(eq(blackjackDailyStats.statDate, date))
          .limit(1);

        const workCount = workAgg?.total ?? 0;
        const sellCount = sellAgg?.total ?? 0;
        const warningCount = warning?.issueUserWarningCount ?? 0;
        const confessionCount = stats?.confessionCount ?? 0;
        const feedingCount = stats?.feedingCount ?? 0;
        const tarotCount = stats?.tarotReadingCount ?? 0;
        const forumCount = stats?.forumSearchCount ?? 0;
        const netWinLoss = blackjack?.netWinLoss ?? 0;

        let workText: string;
        if (workCount === 0) {
          workText = "_今天还没有人打工哦，是都在休息吗？_";
        } else {
          const comment =
            workCount <= 10
              ? "星星之火，可以燎原。感谢每一位打工人的贡献！"
              : workCount <= 30
                ? "打工人的热情正在点燃社区！今天的服务器也因此充满了活力！"
                : workCount <= 60
                  ? "太惊人了！大家简直是社区建设的核心力量！"
                  : "这已经不是打工了，这是在建设巴别塔吧！你们的热情将成为传说！";
          workText = `大家今天一共打工了 **${workCount}** 次！\n_${comment}_`;
        }

        let sellText: string;
        if (sellCount === 0) {
          sellText = "_今天风平浪静，没有人出卖灵魂~_";
        } else {
          const comment =
            sellCount <= 5
              ? "今天也有一些勇敢的灵魂呢！"
              : sellCount <= 20
                ? "看来今天市场不错，大家纷纷出动！"
                : "这是……传说中的“屁股节”吗？太壮观了！";
          sellText = `大家今天一共卖了 **${sellCount}** 次屁股！\n_${comment}_`;
        }

        const blackjackText =
          netWinLoss > 1000
            ? `今天赢麻了！从各位赌怪身上净赚 **${netWinLoss}** 枚${currencyName}！`
            : netWinLoss > 0
              ? `今天运气不错，小赚了 **${netWinLoss}** 枚${currencyName}。明天继续！`
              : netWinLoss === 0
                ? "今天赌场风平浪静，还没开张呢。"
                : netWinLoss >= -1000
                  ? `可恶！今天竟然亏了 **${-netWinLoss}** 枚${currencyName}！你们这些赌怪别太嚣张了！`
                  : `今天要破产了呜呜呜...竟然被大家卷走了 **${-netWinLoss}** 枚${currencyName}！`;

        let warningText: string;
        if (warningCount === 0) {
          warningText = "_今天社区里一派祥和，真是美好的一天！_";
        } else {
          const comment =
            warningCount <= 5
              ? "今天有几个小调皮被好好“教育”了一下呢。"
              : warningCount <= 15
                ? "看来今天秩序维护有点忙，大家要乖乖的哦。"
                : "今天是怎么了？你们这群坏家伙怎么这么烦！";
          warningText = `今天一共“友好”地提醒了 **${warningCount}** 位用户！\n_${comment}_`;
        }

        const confessionComment =
          confessionCount === 0
            ? "今天还没有人向我忏悔，看来大家都是乖孩子呢。"
            : confessionCount <= 5
              ? "一些迷途的羔羊今天找到了方向。"
              : confessionCount <= 15
                ? "忏悔室今天有点忙，愿大家的灵魂都能得到安宁。"
                : "神爱世人，但今天来我这儿寻求慰藉的人也太多了吧！";
        const feedingComment =
          feedingCount === 0
            ? "我今天还没吃饭，肚子有点饿了……"
            : feedingCount <= 10
              ? "谢谢大家的食物，真的很好吃！"
              : feedingCount <= 15
                ? "好饱，好满足！今天的大家也太热情了吧！"
                : "感觉要被大家喂成小猪了！嗝~";
        const tarotComment =
          tarotCount === 0
            ? "今天还没有人找我算塔罗牌欸，难道大家都没有什么烦心事吗？"
            : tarotCount <= 10
              ? "为一些朋友提供了指引，希望他们能顺利解决问题！"
              : tarotCount <= 20
                ? "今天有不少人来找我占卜呢，看来大家都很信赖我呀！"
                : tarotCount <= 30
                  ? "有点忙，但能帮到大家我就很开心啦！"
                  : tarotCount <= 40
                    ? "今天找我占卜的人好多呀，好累哦！"
                    : "塔罗牌都快冒烟了！你们这群好奇宝宝，快把未来的运势都透支啦！";
        const forumComment =
          forumCount === 0
            ? "今天论坛好安静呀，都没有人找我搜东西。"
            : forumCount <= 10
              ? "帮大家找到了一些想要的东西，嘿嘿，不用谢！"
              : forumCount <= 20
                ? `今天我也是个勤劳的${mascotTitle}！`
                : forumCount <= 30
                  ? "好！今天也帮大家解决了很多问题！"
                  : forumCount <= 40
                    ? "哇！帮你们搜了好多色色的东西,你们真的是!"
                    : "感觉整个论坛的资源都被你们翻了个底朝天！";

        return {
          date,
          items: [
            {
              name: "今日回复统计",
              value: undefined,
              text: "_今天的回复统计暂时无法获取。_",
            },
            { name: "社区活跃度", value: workCount, text: workText },
            { name: "今日特色", value: sellCount, text: sellText },
            { name: "赌场风云", value: netWinLoss, text: blackjackText },
            {
              name: `${botName}出动`,
              value: warningCount,
              text: warningText,
            },
            {
              name: "忏悔室",
              value: confessionCount,
              text: `今天有 **${confessionCount}** 人次忏悔了自己的罪过。\n_${confessionComment}_`,
            },
            {
              name: "投喂记录",
              value: feedingCount,
              text: `今天我被投喂了 **${feedingCount}** 次！\n_${feedingComment}_`,
            },
            {
              name: "星辰指引",
              value: tarotCount,
              text: `今日进行了 **${tarotCount}** 次塔罗牌占卜。\n_${tarotComment}_`,
            },
            {
              name: "资源检索",
              value: forumCount,
              text: `今日我帮大家找到了 **${forumCount}** 次资源。\n_${forumComment}_`,
            },
          ],
        };
      },
    },

    transactions: {
      async page(userId: string, page: number, pageSize: number) {
        const [countRow] = await db
          .select({ total: sql<number>`count(*)::int` })
          .from(transactions)
          .where(eq(transactions.userId, userId));
        const total = countRow?.total ?? 0;
        const size = Math.max(1, Math.trunc(pageSize));
        const offset = (Math.max(1, Math.trunc(page)) - 1) * size;
        const rows = await db
          .select({
            amount: transactions.amount,
            reason: transactions.reason,
            at: transactions.timestamp,
          })
          .from(transactions)
          .where(eq(transactions.userId, userId))
          .orderBy(desc(transactions.timestamp), desc(transactions.id))
          .limit(size)
          .offset(offset);
        return { total, items: rows };
      },
    },

    admin: {
      async setBalance(
        adminId: string,
        userId: string,
        balance: number,
        now: Date,
      ): Promise<number> {
        if (!Number.isInteger(balance)) {
          throw new UserError("❌ 无效的金额，请输入纯数字。");
        }
        if (balance < 0) throw new UserError("❌ 余额不能为负数。");
        return db.transaction(async (tx) => {
          await lockUser(tx, userId);
          const diff = balance - (await readBalance(tx, userId));
          if (diff !== 0) {
            await postBalance(tx, userId, diff, `管理员 ${adminId} 修改`, now);
          }
          return balance;
        });
      },
    },

    threadCooldown: {
      async get(userId: string): Promise<ThreadCooldown> {
        const [row] = await db
          .select({
            seconds: threadSettings.cooldownSeconds,
            duration: threadSettings.cooldownDuration,
            limit: threadSettings.cooldownLimit,
          })
          .from(threadSettings)
          .where(eq(threadSettings.userId, userId))
          .limit(1);
        return {
          seconds: row?.seconds ?? null,
          duration: row?.duration ?? null,
          limit: row?.limit ?? null,
        };
      },

      async set(
        userId: string,
        settings: {
          seconds?: number | null;
          duration?: number | null;
          limit?: number | null;
        },
        now: Date,
      ): Promise<void> {
        const validate = (value: number | null | undefined) => {
          if (value === undefined || value === null) return value;
          if (!Number.isInteger(value) || value < 0) {
            throw new UserError("输入的值无效，请确保CD值为非负整数。");
          }
          return value;
        };
        const values: Partial<
          Pick<
            typeof threadSettings.$inferInsert,
            "cooldownSeconds" | "cooldownDuration" | "cooldownLimit"
          >
        > = {};
        if (settings.seconds !== undefined) {
          values.cooldownSeconds = validate(settings.seconds) as number | null;
        }
        if (settings.duration !== undefined) {
          values.cooldownDuration = validate(settings.duration) as number | null;
        }
        if (settings.limit !== undefined) {
          values.cooldownLimit = validate(settings.limit) as number | null;
        }
        if (Object.keys(values).length === 0) return;
        await db
          .insert(threadSettings)
          .values({ userId, ...values, updatedAt: now })
          .onConflictDoUpdate({
            target: threadSettings.userId,
            set: { ...values, updatedAt: now },
          });
      },
    },

    rewards: {
      async dailyMessage(userId: string, now: Date): Promise<boolean> {
        const { DAILY_FIRST_CHAT_REWARD } = await loadCoinConfig();
        const today = beijingDate(now);
        return db.transaction(async (tx) => {
          await lockUser(tx, userId);
          const [row] = await tx
            .select({ lastDailyMessageDate: balances.lastDailyMessageDate })
            .from(balances)
            .where(eq(balances.userId, userId))
            .limit(1);
          // 旧实现把日期解析后比较 `>= today`，同一北京日（含时钟回拨）都不再发。
          if (row?.lastDailyMessageDate && row.lastDailyMessageDate >= today) {
            return false;
          }

          await postBalance(
            tx,
            userId,
            DAILY_FIRST_CHAT_REWARD,
            "每日首次与AI对话奖励",
            now,
          );
          await tx
            .update(balances)
            .set({ lastDailyMessageDate: today, updatedAt: now })
            .where(eq(balances.userId, userId));
          return true;
        });
      },

      async forumPost(
        userId: string,
        channelName: string,
        now: Date,
      ): Promise<number> {
        const { FORUM_POST_REWARD } = await loadCoinConfig();
        return db.transaction(async (tx) => {
          await lockUser(tx, userId);
          const { balance } = await postBalance(
            tx,
            userId,
            FORUM_POST_REWARD,
            `在频道 ${channelName} 发布新帖`,
            now,
          );
          return balance;
        });
      },
    },
  };
}
