import { int, obj, opt, str } from "@earendil-works/pi-schema";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { DiscordPort, ReplyInput } from "@bg/core";
import {
  dateToSnowflake,
  formatBeijingDateTime,
  isDateOnly,
  parseBeijingDateTime,
  toolResult,
} from "./shared.ts";

export const SUMMARIZE_CHANNEL_TOOL_NAME = "summarize_channel";

export const summarizeChannelParameters = obj({
  limit: opt(
    int({
      default: 200,
      description: "要获取的消息数量，默认200条。",
    }),
  ),
  hours_ago: opt(
    int({
      description: "获取最近多少小时的消息，设置后优先于 start_date",
    }),
  ),
  start_date: opt(
    str({
      description:
        "开始日期或时间 (格式: YYYY-MM-DD 或 YYYY-MM-DD HH:MM)，时间为北京时间",
    }),
  ),
  end_date: opt(
    str({
      description:
        "结束日期或时间 (格式: YYYY-MM-DD 或 YYYY-MM-DD HH:MM)，时间为北京时间",
    }),
  ),
});

export interface SummarizeChannelDeps {
  discord: DiscordPort;
}

export interface SummarizeRange {
  after?: Date;
  before?: Date;
}

const START_DATE_ERROR =
  "`start_date` 格式不正确，请使用 YYYY-MM-DD 或 YYYY-MM-DD HH:MM 格式。";
const END_DATE_ERROR =
  "`end_date` 格式不正确，请使用 YYYY-MM-DD 或 YYYY-MM-DD HH:MM 格式。";

/** hours_ago 优先于 start_date；end_date 只给日期时按“到当天结束”处理。 */
export function parseSummarizeRange(
  params: {
    hours_ago?: number;
    start_date?: string;
    end_date?: string;
  },
  now: Date,
): SummarizeRange {
  const range: SummarizeRange = {};

  if (params.hours_ago) {
    range.after = new Date(now.getTime() - params.hours_ago * 3_600_000);
  } else if (params.start_date) {
    const parsed = parseBeijingDateTime(params.start_date);
    if (!parsed) throw new Error(START_DATE_ERROR);
    range.after = parsed;
  }

  if (params.end_date) {
    const parsed = parseBeijingDateTime(params.end_date);
    if (!parsed) throw new Error(END_DATE_ERROR);
    range.before = isDateOnly(params.end_date)
      ? new Date(parsed.getTime() + 86_400_000)
      : parsed;
  }

  return range;
}

export function createSummarizeChannelTool(deps: SummarizeChannelDeps) {
  return (input: ReplyInput): AgentTool<typeof summarizeChannelParameters> => ({
    name: SUMMARIZE_CHANNEL_TOOL_NAME,
    label: "总结",
    description: "被要求总结时必须使用, 获取当前频道的消息历史。",
    parameters: summarizeChannelParameters,
    execute: async (_toolCallId, params) => {
      const limit = Math.min(params.limit ?? 200, 500);
      const range = parseSummarizeRange(params, input.now);

      const messages = await deps.discord.fetchMessages(input.channel.id, {
        limit,
        ...(range.before ? { before: dateToSnowflake(range.before) } : {}),
        ...(range.after ? { after: dateToSnowflake(range.after) } : {}),
      });

      const lines: string[] = [];
      for (const message of messages) {
        if (message.isBot || !message.content.trim()) continue;
        if (range.after && message.createdAt < range.after) continue;
        if (range.before && message.createdAt >= range.before) continue;
        lines.push(
          `${message.authorName}(${formatBeijingDateTime(message.createdAt)}): ${message.content}`,
        );
      }

      if (lines.length === 0) return toolResult("在指定范围内没有找到消息。", {
        count: 0,
        range,
      });
      return toolResult(lines.join("\n"), { count: lines.length, range });
    },
  });
}
