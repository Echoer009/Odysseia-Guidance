import { obj, oneOf, opt } from "@earendil-works/pi-schema";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { and, asc, desc, eq } from "drizzle-orm";
import type { ReplyInput } from "@bg/core";
import type { Db } from "@bg/db";
import { conversationBlocks, documents } from "@bg/db";
import { toolResult } from "./shared.ts";

export const GATHER_CONTEXT_TOOL_NAME = "gather_context";

export const gatherContextParameters = obj({
  scope: opt(
    oneOf(["impression", "conversation", "all"], {
      default: "all",
      description:
        "查询范围：" +
        "impression=你对当前用户的个人印象和了解；" +
        "conversation=你和当前用户最近的对话记录；" +
        "all=以上全部，一次性获取。" +
        "如果不确定需要什么，使用 all。",
    }),
  ),
});

export interface GatherContextToolDeps {
  db: Db;
}

/** 旧 conversation_block_service.format_time_description。 */
export function formatTimeDescription(start: Date, now: Date): string {
  const deltaSeconds = (now.getTime() - start.getTime()) / 1000;
  const startOfToday = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const startOfBlock = Date.UTC(
    start.getUTCFullYear(),
    start.getUTCMonth(),
    start.getUTCDate(),
  );
  const daysDiff = Math.floor((startOfToday - startOfBlock) / 86_400_000);

  if (deltaSeconds < 60) return "刚刚";
  if (deltaSeconds < 3600) return `${Math.floor(deltaSeconds / 60)}分钟前`;
  if (daysDiff === 0) return `${Math.floor(deltaSeconds / 3600)}小时前`;
  if (daysDiff === 1) return "昨天";
  if (daysDiff === 2) return "前天";
  if (daysDiff < 7) return `${daysDiff}天前`;
  if (daysDiff < 14) return "上周";
  if (daysDiff < 30) return `${Math.floor(daysDiff / 7)}周前`;
  if (daysDiff < 60) return "上个月";
  if (daysDiff < 90) return "2个月前";
  if (daysDiff < 365) return `${Math.floor(daysDiff / 30)}个月前`;
  return `${Math.floor(daysDiff / 365)}年前`;
}

interface GatherResults {
  impression?: string;
  conversation?: string;
}

export function createGatherContextTool(deps: GatherContextToolDeps) {
  return (input: ReplyInput): AgentTool<typeof gatherContextParameters> => ({
    name: GATHER_CONTEXT_TOOL_NAME,
    label: "获取用户上下文",
    description:
      "获取当前用户的个人印象和最近对话记录。\n\n" +
      "当你对当前用户的偏好、历史互动等信息不确定时，\n" +
      "应主动调用此工具获取相关上下文，而非凭猜测回复。",
    parameters: gatherContextParameters,
    execute: async (_toolCallId, params) => {
      const scope = params.scope ?? "all";
      const userId = input.author.id;
      const results: GatherResults = {};

      if (scope === "impression" || scope === "all") {
        const [member] = await deps.db
          .select({ metadata: documents.metadata })
          .from(documents)
          .where(
            and(eq(documents.kind, "member"), eq(documents.authorId, userId)),
          )
          .orderBy(asc(documents.id))
          .limit(1);
        const metadata = member?.metadata as
          | { personalSummary?: unknown }
          | undefined;
        if (
          typeof metadata?.personalSummary === "string" &&
          metadata.personalSummary.trim()
        ) {
          results.impression = metadata.personalSummary;
        }
      }

      if (scope === "conversation" || scope === "all") {
        const [block] = await deps.db
          .select({
            conversationText: conversationBlocks.conversationText,
            startTime: conversationBlocks.startTime,
            endTime: conversationBlocks.endTime,
          })
          .from(conversationBlocks)
          .where(eq(conversationBlocks.discordId, userId))
          .orderBy(desc(conversationBlocks.startTime))
          .limit(1);
        if (block) {
          const timeDescription = formatTimeDescription(
            block.startTime,
            input.now,
          );
          results.conversation =
            `以下是你与用户在 ${timeDescription} 的对话记录：\n` +
            block.conversationText;
        }
      }

      const lines: string[] = [];
      if (results.impression) {
        lines.push(`【个人印象】\n${results.impression}`);
      }
      if (results.conversation) {
        lines.push(`【最近对话】\n${results.conversation}`);
      }
      if (lines.length === 0) {
        return toolResult("未找到相关信息", { scope, results: {} });
      }
      return toolResult(lines.join("\n\n"), { scope, results });
    },
  });
}
