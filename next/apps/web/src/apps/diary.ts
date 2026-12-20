import { sql } from "drizzle-orm";
import type { Db } from "@bg/db";
import type { DiscordAuth } from "../discord.ts";
import { json, type WebApp } from "../http.ts";
import { userRoute } from "./guidance.ts";
import script from "./data/diary-script.json";

/** 类脑娘第一次能与人对话的日子 */
const BIRTH_DATE = "2025-09-14";

type StatKey = "feeding" | "work" | "blackjack" | "loan" | "coin" | "namecard" | "tarot" | "forum" | "reply" | "affection";

interface ScriptPage {
  type: "text" | "stat" | "gallery";
  date: string;
  mood: string;
  expression: string;
  text: string;
  stat?: StatKey;
  category?: string;
  items?: string[];
}

/** 前端读的日记结构，字段名沿用旧接口 */
export interface DiaryEntry {
  type: ScriptPage["type"];
  date: string;
  mood: string;
  expression: string;
  text: string;
  data_label?: string;
  data_value?: string;
  data_secondary?: string;
  gallery_category?: string;
  gallery_items?: string[];
}

export interface Diary {
  bot_name: string;
  currency_name: string;
  birth_date: string;
  days_alive: number;
  entries: DiaryEntry[];
}

export interface DiaryStats {
  namecardTotal: number;
  firstNamecardAt: Date | null;
  feedingCount: number;
  confessionCount: number;
  threadCount: number;
  firstThreadAt: Date | null;
  totalEarned: number;
  totalSpent: number;
  workCount: number;
  sellBodyCount: number;
  blackjackNet: number;
  activeLoans: number;
  activeLoanAmount: number;
  repaidLoans: number;
  totalAffection: number;
  tarotTotal: number;
  totalReplies: number;
}

/** 全部统计一条 SQL 取完；表都在新库 */
export async function collectDiaryStats(db: Db): Promise<DiaryStats> {
  const result = await db.execute<Record<string, string | null>>(sql`
    select
      (select count(*) from knowledge.documents where kind = 'member') as namecard_total,
      (select min(created_at) from knowledge.documents where kind = 'member') as first_namecard_at,
      (select count(*) from economy.interaction_logs where type = 'feeding') as feeding_count,
      (select count(*) from economy.interaction_logs where type = 'confession') as confession_count,
      (select count(*) from knowledge.documents where kind = 'forum_thread') as thread_count,
      (select min((metadata->>'createdAt')::timestamptz) from knowledge.documents
        where kind = 'forum_thread' and metadata->>'createdAt' <> '') as first_thread_at,
      (select coalesce(sum(amount) filter (where amount > 0), 0) from economy.transactions) as total_earned,
      (select coalesce(-sum(amount) filter (where amount < 0), 0) from economy.transactions) as total_spent,
      (select count(*) from economy.transactions where reason = '打工奖励') as work_count,
      (select count(*) from economy.transactions where reason = '卖屁股奖励') as sell_body_count,
      (select coalesce(sum(amount), 0) from economy.transactions where reason like '21点%') as blackjack_net,
      (select count(*) from economy.loans where status = 'active') as active_loans,
      (select coalesce(sum(amount), 0) from economy.loans where status = 'active') as active_loan_amount,
      (select count(*) from economy.loans where status <> 'active') as repaid_loans,
      (select coalesce(sum(points), 0) from users.affection) as total_affection,
      (select coalesce(sum(tarot_reading_count), 0) from games.daily_stats) as tarot_total,
      (select coalesce(sum(reply_count), 0) from games.daily_reply_stats) as total_replies
  `);
  // postgres-js 直接返回行数组，pglite 返回 { rows }
  const rows = Array.isArray(result) ? (result as Record<string, string | null>[]) : result.rows;
  const row = rows[0]!;
  const num = (key: string) => Number(row[key] ?? 0);
  const date = (key: string) => (row[key] ? new Date(row[key]!) : null);
  return {
    namecardTotal: num("namecard_total"),
    firstNamecardAt: date("first_namecard_at"),
    feedingCount: num("feeding_count"),
    confessionCount: num("confession_count"),
    threadCount: num("thread_count"),
    firstThreadAt: date("first_thread_at"),
    totalEarned: num("total_earned"),
    totalSpent: num("total_spent"),
    workCount: num("work_count"),
    sellBodyCount: num("sell_body_count"),
    blackjackNet: num("blackjack_net"),
    activeLoans: num("active_loans"),
    activeLoanAmount: num("active_loan_amount"),
    repaidLoans: num("repaid_loans"),
    totalAffection: num("total_affection"),
    tarotTotal: num("tarot_total"),
    totalReplies: num("total_replies"),
  };
}

const n = (value: number) => value.toLocaleString("en-US");

function chineseDate(value: Date | null): string {
  if (!value) return "无记录";
  const d = new Date(value.getTime() + 8 * 3600_000);
  return `${d.getUTCFullYear()}年${String(d.getUTCMonth() + 1).padStart(2, "0")}月${String(d.getUTCDate()).padStart(2, "0")}日`;
}

/** 旧 diary_service._resolve_stat：[边注标题, 主数字, 次要一行] */
function resolveStat(key: StatKey, s: DiaryStats, cur: string): [string, string, string | null] {
  switch (key) {
    case "feeding":
      return ["投喂与忏悔", `被投喂 ${n(s.feedingCount)} 次`, `听忏悔 ${n(s.confessionCount)} 次`];
    case "work":
      return ["打工与卖屁股", `打工 ${n(s.workCount)} 次`, `「卖屁股」${n(s.sellBodyCount)} 次`];
    case "blackjack":
      return s.blackjackNet >= 0
        ? ["21点", `你们赢走了 ${n(s.blackjackNet)} 枚${cur}`, null]
        : ["21点", `你们输给了我 ${n(-s.blackjackNet)} 枚${cur}`, null];
    case "loan":
      return ["借款", `还有 ${s.activeLoans} 笔没还（${n(s.activeLoanAmount)} 枚${cur}）`, `已还清 ${s.repaidLoans} 笔`];
    case "coin":
      return [cur, `发出 ${n(s.totalEarned)} · 花掉 ${n(s.totalSpent)}`, `还剩 ${n(s.totalEarned - s.totalSpent)} 枚`];
    case "namecard":
      return ["名片", `有 ${s.namecardTotal} 个人把名片交给了我`, `第一张是 ${chineseDate(s.firstNamecardAt)} 收到的`];
    case "tarot":
      return ["塔罗", `翻开了 ${n(s.tarotTotal)} 次塔罗牌`, null];
    case "forum":
      return ["论坛", `论坛里有 ${n(s.threadCount)} 篇帖子`, `最早的一篇在 ${chineseDate(s.firstThreadAt)}`];
    case "reply":
      return ["回复", `我回复了你们 ${n(s.totalReplies)} 次`, null];
    case "affection":
      return ["好感度", `好感度加起来有 ${n(s.totalAffection)} 点`, null];
  }
}

export function buildDiary(
  stats: DiaryStats,
  identity: { botName: string; currencyName: string },
  now: Date,
): Diary {
  const entries = (script as ScriptPage[]).map((page) => {
    const entry: DiaryEntry = {
      type: page.type,
      date: page.date,
      mood: page.mood,
      expression: page.expression,
      text: page.text,
    };
    if (page.type === "stat" && page.stat) {
      const [label, value, secondary] = resolveStat(page.stat, stats, identity.currencyName);
      entry.data_label = label;
      entry.data_value = value;
      if (secondary !== null) entry.data_secondary = secondary;
    } else if (page.type === "gallery") {
      entry.gallery_category = page.category ?? "food";
      entry.gallery_items = page.items ?? [];
    }
    return entry;
  });
  const today = new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
  return {
    bot_name: identity.botName,
    currency_name: identity.currencyName,
    birth_date: BIRTH_DATE,
    days_alive: Math.round((Date.parse(today) - Date.parse(BIRTH_DATE)) / 86_400_000),
    entries,
  };
}

export interface DiaryDeps {
  db: Db;
  auth: DiscordAuth;
  identity: { botName: string; currencyName: string };
}

export function createDiaryApp(deps: DiaryDeps): WebApp {
  return {
    name: "diary",
    port: 8003,
    routes: [
      deps.auth.tokenRoute,
      userRoute(deps.auth),
      {
        method: "GET",
        path: "/api/diary",
        async handler(req) {
          await deps.auth.user(req);
          return json(buildDiary(await collectDiaryStats(deps.db), deps.identity, new Date()));
        },
      },
    ],
  };
}
