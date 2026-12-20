import { obj } from "@earendil-works/pi-schema";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { and, desc, eq, gte, like, lt, lte, sql } from "drizzle-orm";
import type { DiscordPort, ReplyInput } from "@bg/core";
import type { Db } from "@bg/db";
import {
  affection,
  documents,
  interactionLogs,
  transactions,
  yearlySummaryLog,
} from "@bg/db";
import {
  BEIJING_OFFSET_MS,
  resolveIdentity,
  toolResult,
  type ToolIdentity,
} from "./shared.ts";

export const GET_YEARLY_SUMMARY_TOOL_NAME = "get_yearly_summary";

export const yearlySummaryParameters = obj({});

/** 旧 get_yearly_summary.generation_limit：每人每年最多发 3 次。 */
export const YEARLY_SUMMARY_LIMIT = 3;

export interface YearlySummaryToolDeps {
  db: Db;
  discord: DiscordPort;
  identity?: Partial<ToolIdentity>;
}

export interface YearlyData {
  user_id: string;
  year: number;
  total_coins_earned: number;
  total_coins_spent: number;
  most_frequent_purchase: string;
  feeding_count: number;
  confession_count: number;
  affection_points: number;
  personal_summary?: string;
}

export function beijingYear(now: Date): number {
  return new Date(now.getTime() + BEIJING_OFFSET_MS).getUTCFullYear();
}

function yearRange(year: number): { start: Date; end: Date } {
  const start = new Date(Date.UTC(year, 0, 1) - BEIJING_OFFSET_MS);
  const end = new Date(Date.UTC(year + 1, 0, 1) - BEIJING_OFFSET_MS - 1);
  return { start, end };
}

/** 旧 _get_user_summary_data 的新库版本。 */
export async function loadYearlyData(
  db: Db,
  userId: string,
  year: number,
): Promise<YearlyData> {
  const { start, end } = yearRange(year);

  const [totals] = await db
    .select({
      earned: sql<number>`coalesce(sum(case when ${transactions.amount} > 0 then ${transactions.amount} else 0 end), 0)::int`,
      spent: sql<number>`coalesce(sum(case when ${transactions.amount} < 0 then -${transactions.amount} else 0 end), 0)::int`,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.userId, userId),
        gte(transactions.timestamp, start),
        lte(transactions.timestamp, end),
      ),
    );

  const [purchase] = await db
    .select({
      reason: transactions.reason,
      count: sql<number>`count(*)::int`,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.userId, userId),
        gte(transactions.timestamp, start),
        lte(transactions.timestamp, end),
        lt(transactions.amount, 0),
        like(transactions.reason, "购买商品%"),
      ),
    )
    .groupBy(transactions.reason)
    .orderBy(desc(sql`count(*)`))
    .limit(1);

  const [feed] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(interactionLogs)
    .where(
      and(
        eq(interactionLogs.userId, userId),
        eq(interactionLogs.type, "feeding"),
        gte(interactionLogs.timestamp, start),
        lte(interactionLogs.timestamp, end),
      ),
    );
  const [confession] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(interactionLogs)
    .where(
      and(
        eq(interactionLogs.userId, userId),
        eq(interactionLogs.type, "confession"),
        gte(interactionLogs.timestamp, start),
        lte(interactionLogs.timestamp, end),
      ),
    );

  const [affectionRow] = await db
    .select({ points: affection.points })
    .from(affection)
    .where(eq(affection.userId, userId))
    .limit(1);

  const [member] = await db
    .select({ metadata: documents.metadata })
    .from(documents)
    .where(and(eq(documents.kind, "member"), eq(documents.authorId, userId)))
    .limit(1);
  const metadata = member?.metadata as
    | { personalSummary?: unknown }
    | undefined;
  const personalSummary =
    typeof metadata?.personalSummary === "string" &&
    metadata.personalSummary.trim()
      ? metadata.personalSummary
      : undefined;

  return {
    user_id: userId,
    year,
    total_coins_earned: Number(totals?.earned ?? 0),
    total_coins_spent: Number(totals?.spent ?? 0),
    most_frequent_purchase: purchase?.reason
      ? purchase.reason.replace("购买商品: ", "")
      : "暂无记录",
    feeding_count: Number(feed?.count ?? 0),
    confession_count: Number(confession?.count ?? 0),
    affection_points: affectionRow?.points ?? 0,
    personal_summary: personalSummary,
  };
}

export function createGetYearlySummaryTool(deps: YearlySummaryToolDeps) {
  const identity = resolveIdentity(deps.identity);
  return (input: ReplyInput): AgentTool<typeof yearlySummaryParameters> => ({
    name: GET_YEARLY_SUMMARY_TOOL_NAME,
    label: "年度总结",
    description:
      "为当前用户生成年度活动总结报告并通过私信发送。\n" +
      "无需任何参数，系统自动识别用户身份。",
    parameters: yearlySummaryParameters,
    execute: async () => {
      const userId = input.author.id;
      const year = beijingYear(input.now);
      const [used] = await deps.db
        .select({ count: sql<number>`count(*)::int` })
        .from(yearlySummaryLog)
        .where(and(eq(yearlySummaryLog.userId, userId), eq(yearlySummaryLog.year, year)));
      if ((used?.count ?? 0) >= YEARLY_SUMMARY_LIMIT) {
        return toolResult(
          `你今年的 ${year} 年度总结生成次数已经用完啦（最多 ${YEARLY_SUMMARY_LIMIT} 次）。`,
          { status: "limit_reached", user_id: userId, year },
        );
      }
      const data = await loadYearlyData(deps.db, userId, year);

      // 旧版 Tier 1/2 用 AI 写长文；tools 包不接模型，统一用数据 Embed，
      // 有名片摘要的用户额外展示记忆摘要。
      const fields = [
        {
          name: `🪙 赚取${identity.currencyName}`,
          value: `\`${data.total_coins_earned}\` 枚`,
          inline: true,
        },
        {
          name: `💸 花费${identity.currencyName}`,
          value: `\`${data.total_coins_spent}\` 枚`,
          inline: true,
        },
        { name: "💖 最爱买", value: `\`${data.most_frequent_purchase}\``, inline: true },
        { name: "🥰 投喂次数", value: `\`${data.feeding_count}\` 次`, inline: true },
        { name: "🙏 忏悔次数", value: `\`${data.confession_count}\` 次`, inline: true },
      ];
      if (data.personal_summary) {
        fields.push({
          name: "💭 我对你的记忆",
          value: data.personal_summary.slice(0, 1024),
          inline: false,
        });
      }

      const embed: Record<string, unknown> = {
        title: `✨ ${input.author.displayName} 的 ${year} 年度报告`,
        description: "你好呀！这是我们一起度过的又一年，来看看你留下的足迹吧！",
        color: 0x49989a,
        fields,
        footer: { text: `${year} 感谢有你，期待新的一年！` },
      };

      if (input.guildId) {
        const member = await deps.discord.fetchMember(input.guildId, userId);
        if (member) embed.thumbnail = { url: member.avatarUrl };
      }

      const sent = await deps.discord.sendDm(userId, { embeds: [embed] });
      if (!sent) {
        return toolResult(
          "看来你关闭了接收服务器成员私信的选项，我没法把总结发给你哦。",
          { status: "dm_closed", user_id: userId, year },
        );
      }

      await deps.db.insert(yearlySummaryLog).values({ userId, year, sentAt: input.now });
      return toolResult(
        `你的 ${year} 年度报告已经发送到你的私信啦，快去看看吧！`,
        { status: "success", user_id: userId, year, data },
      );
    },
  });
}
